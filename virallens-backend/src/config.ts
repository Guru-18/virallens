import { z } from "zod";

// All configuration comes from the environment. Secrets never live in the repo:
// see .env.example at the repo root.
const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  FRONTEND_ORIGIN: z.string().url().default("http://localhost:3000"),
  // Set to "true" when the app is served over HTTPS so the session cookie is Secure.
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),

  // Signs session JWTs (HS256). Generate with: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters (use a random value)"),
  SESSION_DAYS: z.coerce.number().int().positive().default(7),

  ANTHROPIC_API_KEY: z.string().min(1, "ANTHROPIC_API_KEY is required"),
  ANSWER_MODEL: z.string().default("claude-opus-5-5"),
  ANSWER_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),

  VOYAGE_API_KEY: z.string().min(1, "VOYAGE_API_KEY is required"),
  // Must produce 1024-dimensional vectors (chunks.embedding is vector(1024)).
  EMBED_MODEL: z.string().default("voyage-3.5"),
  RERANK_MODEL: z.string().default("rerank-2.5"),
  // Retrieved passages scoring below this after reranking are dropped. If none
  // survive, the app says it could not find the answer instead of guessing.
  RERANK_MIN_SCORE: z.coerce.number().default(0.25),
  // Voyage per-minute limits the client paces itself to. Accounts without a payment method
  // are detected automatically and dropped to 3 RPM / 10K TPM; set these to start there.
  VOYAGE_RPM: z.coerce.number().int().positive().default(2000),
  VOYAGE_TPM: z.coerce.number().int().positive().default(2_000_000),

  MAX_UPLOAD_MB: z.coerce.number().default(25),
  MAX_PAGES: z.coerce.number().int().default(1000),
  // Pages with no text layer (scans) are transcribed by Claude, up to this many per document.
  MAX_OCR_PAGES: z.coerce.number().int().default(40),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const config = parsed.data;
