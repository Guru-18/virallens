export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  // Required by the API's CSRF check on state-changing requests.
  headers.set("X-Requested-With", "virallens");
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include" });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data);
  return data as T;
}

// ---------------------------------------------------------------------------
// Types mirrored from the API

export type User = { id: string; email: string };

export type DocVersionView = {
  id: string;
  version: number;
  filename: string;
  paged: boolean;
  sizeBytes: number;
  status: "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  warnings: string[];
  pageCount: number | null;
  chunkCount: number | null;
  summary: { summary: string; topics: string[]; suggested_questions: string[] } | null;
  createdAt: string;
  readyAt: string | null;
};

export type DocFamily = {
  familyId: string;
  filename: string;
  current: DocVersionView | null;
  pending: DocVersionView | null;
  versions: { id: string; version: number; filename: string; status: string; createdAt: string }[];
  updatedAt: string;
};

export type Source = {
  n: number;
  documentId: string;
  familyId: string;
  filename: string;
  version: number;
  paged: boolean;
  pageStart: number;
  pageEnd: number;
  quotes: string[];
  superseded?: boolean;
};

export type MessageContent = {
  text: string;
  segments?: { text: string; cites: number[] }[];
  sources?: Source[];
  searchedFor?: string;
  uncited?: boolean;
  documents?: string[] | null;
  effort?: Effort;
  reasoning?: string;
};

/** How hard Claude thinks before answering. Higher is slower but more careful. */
export type Effort = "low" | "medium" | "high";
export type Stage = "searching" | "answering" | "not_found";

export type Message = {
  id: string;
  role: "user" | "assistant";
  kind: "question" | "answer" | "no_answer" | "redacted" | "error";
  content: MessageContent;
  createdAt: string;
};

export type Conversation = { id: string; title: string; updatedAt?: string };

// ---------------------------------------------------------------------------

/** POSTs a question and reads the server-sent event stream of the answer. */
export async function ask(
  conversationId: string,
  question: string,
  documents: string[] | undefined,
  effort: Effort,
  on: {
    status: (s: { stage: Stage; passages?: number }) => void;
    thinking: (text: string) => void;
    delta: (text: string) => void;
    done: (m: Message) => void;
    error: (m: Message | null, msg?: string) => void;
  },
  signal?: AbortSignal,
) {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-Requested-With": "virallens" },
      body: JSON.stringify({ question, documents, effort }),
      signal,
    });
  } catch {
    if (!signal?.aborted) on.error(null, "Can't reach the server. Check your connection and try again.");
    return;
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    on.error(null, data.error ?? `Request failed (${res.status})`);
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const event = /^event: (.*)$/m.exec(raw)?.[1];
        const data = /^data: (.*)$/m.exec(raw)?.[1];
        if (!event || !data) continue;
        const payload = JSON.parse(data);
        if (event === "status") on.status(payload);
        else if (event === "thinking") on.thinking(payload.text);
        else if (event === "delta") on.delta(payload.text);
        else if (event === "done") {
          finished = true;
          on.done(payload.message);
        } else if (event === "error") {
          finished = true;
          on.error(payload.message);
        }
      }
    }
  } catch {
    if (signal?.aborted) return;
  }
  if (!finished && !signal?.aborted) on.error(null, "The connection was interrupted. Please try again.");
}
