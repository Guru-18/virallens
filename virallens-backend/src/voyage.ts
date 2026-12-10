import { config } from "./config.js";
import { EMBED_DIMENSIONS } from "./db.js";

// Voyage has no first-party TypeScript SDK we want to depend on; its REST API is two endpoints.
const BASE = "https://api.voyageai.com/v1";

export class VoyageRateLimitError extends Error {}

/**
 * Client-side limiter for Voyage's per-minute request (RPM) and token (TPM) limits.
 *
 * Paid accounts get high limits, but an account without a payment method is held to
 * 3 RPM and 10K TPM. A single embed batch of 64 chunks is ~30K tokens, so without this
 * every upload on such an account fails however long we retry. The limiter starts at the
 * configured limits and drops to the reduced ones the first time Voyage says so; batches
 * are then sized to fit and requests are spaced across the minute.
 */
const REDUCED = { rpm: 3, tpm: 10_000 };
const WINDOW_MS = 60_000;
// Voyage's per-request token cap for voyage-3.5 is 320K; stay well under it.
const MAX_REQUEST_TOKENS = 100_000;

const limits = { rpm: config.VOYAGE_RPM, tpm: config.VOYAGE_TPM };
let used: { at: number; tokens: number }[] = [];

/** Conservative token estimate (Voyage counts tables and numbers at fewer chars per token). */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3) + 1;

/** The most tokens one request may carry under the current limits. */
export function requestBudget(): number {
  return Math.min(MAX_REQUEST_TOKENS, Math.floor(limits.tpm * 0.8));
}

async function acquire(tokens: number): Promise<void> {
  for (;;) {
    const now = Date.now();
    used = used.filter((u) => now - u.at < WINDOW_MS);
    const spent = used.reduce((s, u) => s + u.tokens, 0);
    if (used.length < limits.rpm && (spent + tokens <= limits.tpm || used.length === 0)) {
      used.push({ at: now, tokens });
      return;
    }
    // Wait until the oldest request leaves the window.
    const wait = WINDOW_MS - (now - used[0]!.at) + 250;
    await new Promise((r) => setTimeout(r, wait));
  }
}

function switchToReduced() {
  if (limits.rpm <= REDUCED.rpm && limits.tpm <= REDUCED.tpm) return false;
  limits.rpm = Math.min(limits.rpm, REDUCED.rpm);
  limits.tpm = Math.min(limits.tpm, REDUCED.tpm);
  console.warn(
    `Voyage account is on reduced rate limits (${REDUCED.rpm} RPM, ${REDUCED.tpm} TPM). ` +
      "Uploads will index slowly. Add a payment method at dashboard.voyageai.com to lift this.",
  );
  // The minute that triggered this is spent; make the next request wait it out.
  used = [{ at: Date.now(), tokens: limits.tpm }];
  return true;
}

/** Thrown inside this module when the request must be re-sized for the reduced limits. */
class ResizeNeeded extends Error {}

// Waits between retries on 429/5xx. Rate limits are per minute, so the schedule spans about two minutes.
const BACKOFF_MS = [5_000, 10_000, 20_000, 30_000, 60_000];

async function call<T>(path: string, body: unknown, tokens: number, attempt = 0): Promise<T> {
  await acquire(tokens);
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.VOYAGE_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 429) {
    const text = await res.text();
    if (/reduced rate limits|payment method/i.test(text) && switchToReduced()) {
      if (tokens > requestBudget()) throw new ResizeNeeded();
      return call<T>(path, body, tokens, attempt);
    }
    if (attempt >= BACKOFF_MS.length) {
      throw new VoyageRateLimitError(`Voyage ${path} rate limited: ${text.slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, retryWait(res, attempt)));
    return call<T>(path, body, tokens, attempt + 1);
  }
  if (res.status >= 500 && attempt < BACKOFF_MS.length) {
    await new Promise((r) => setTimeout(r, retryWait(res, attempt)));
    return call<T>(path, body, tokens, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`Voyage ${path} failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

function retryWait(res: Response, attempt: number): number {
  const retryAfter = Number(res.headers.get("retry-after"));
  return Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 60_000) : BACKOFF_MS[attempt]!;
}

type EmbedResponse = { data: { embedding: number[]; index: number }[] };

/** Embeds texts in batches. input_type lets Voyage use its asymmetric query/document prompts. */
export async function embed(texts: string[], inputType: "document" | "query"): Promise<number[][]> {
  const out: number[][] = new Array(texts.length);
  let i = 0;
  while (i < texts.length) {
    // Batches are bounded by count and by the token budget, which shrinks on reduced limits.
    const budget = requestBudget();
    const idx: number[] = [];
    let tokens = 0;
    while (i + idx.length < texts.length && idx.length < 64) {
      const t = estimateTokens(texts[i + idx.length]!);
      if (idx.length && tokens + t > budget) break;
      idx.push(i + idx.length);
      tokens += t;
    }
    try {
      const r = await call<EmbedResponse>(
        "/embeddings",
        { input: idx.map((j) => texts[j]), model: config.EMBED_MODEL, input_type: inputType, output_dimension: EMBED_DIMENSIONS },
        tokens,
      );
      for (const d of r.data) out[idx[d.index]!] = d.embedding;
      i += idx.length;
    } catch (err) {
      if (err instanceof ResizeNeeded) continue; // re-form this batch under the new budget
      throw err;
    }
  }
  return out;
}

type RerankResponse = { data: { index: number; relevance_score: number }[] };

/**
 * Reranks documents against the query. Rerank tokens are (query tokens x documents) + document
 * tokens; when that exceeds the budget, the lowest-ranked candidates (the input is in rank order)
 * are left out rather than failing the question.
 */
export async function rerank(
  query: string,
  documents: string[],
  topK: number,
): Promise<{ index: number; score: number }[]> {
  if (!documents.length) return [];
  for (;;) {
    const budget = requestBudget();
    const q = estimateTokens(query);
    let n = 0;
    let tokens = 0;
    // Rerank truncates each document to its context; a chunk is ~600 tokens at most.
    while (n < documents.length) {
      const t = q + Math.min(estimateTokens(documents[n]!), 2_000);
      if (n && tokens + t > budget) break;
      tokens += t;
      n++;
    }
    try {
      const r = await call<RerankResponse>(
        "/rerank",
        { query, documents: documents.slice(0, n), model: config.RERANK_MODEL, top_k: Math.min(topK, n), truncation: true },
        tokens,
      );
      return r.data.map((d) => ({ index: d.index, score: d.relevance_score }));
    } catch (err) {
      if (err instanceof ResizeNeeded) continue;
      throw err;
    }
  }
}
