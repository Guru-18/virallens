# ViralLens Docs: chat with your documents

Sign up, upload PDFs, Word files or text, and ask questions in plain language. Every answer quotes the exact passages it came from, and when the documents don't contain the answer, the app says so instead of guessing.

Stack: Next.js 16 + Tailwind CSS 4 (frontend), Express 5 + TypeScript (API), Prisma 7 on Postgres 17 + pgvector, Claude Opus 5.5 (answers), Voyage AI (embeddings and reranking).

**Contents:** [Run it](#run-it) · [What v1 does](#what-v1-does) · [How it works](#how-it-works) · [Decisions and trade-offs](#decisions-and-trade-offs) · [Not built](#what-i-chose-not-to-build-and-why) · [Risks](#biggest-risks) · [AI setup](#ai-setup) · [Demo](#demo-video)

## Run it

You need Docker, an [Anthropic API key](https://console.anthropic.com/) and a [Voyage AI key](https://dash.voyageai.com/).

```bash
cp .env.example .env        # fill in ANTHROPIC_API_KEY, VOYAGE_API_KEY and a random JWT_SECRET (32+ chars)
docker compose up --build   # one command: database, API and web app
```

Open http://localhost:3000, create an account and upload a document. Migrations run automatically on startup.

- Make a `JWT_SECRET` with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
- **Voyage without a payment method works, but slowly.** Such accounts are limited to 3 requests and 10K tokens per minute. The app detects this and paces itself, so a 12-page PDF takes about 2 minutes to index and a question about a minute. Adding a payment method (new accounts include free tokens) makes both take seconds.

**Local development** (Postgres with pgvector running, `DATABASE_URL` set in `.env`):

```bash
cd virallens-backend && npm install && npm run dev     # applies migrations, API on :4000
cd virallens-frontend && npm install && npm run dev    # web on :3000
cd virallens-backend && npm run typecheck && npm test  # 11 unit tests, no network or DB needed
cd virallens-frontend && npx tsc --noEmit && npm run lint && npm run build
```

## What v1 does

- **Accounts:** sign up, sign in, sign out everywhere, delete account (removes everything).
- **Documents:** upload PDF, DOCX, TXT, Markdown or CSV (drag anywhere onto the panel). Each gets a summary, topics and suggested questions. Upload a new version and answers switch to it. Delete a document, or an old version, and it's gone.
- **Questions:** answers stream in with numbered citations; each source shows the file, page, version and the exact quoted rows. You can focus a question on chosen documents.
- **Reasoning level:** Quick, Balanced or Thorough. Thorough reads more passages and thinks longer, for tables, comparisons and calculations. While Claude thinks, a short summary of its reasoning appears; afterwards it sits behind "Show reasoning".
- **Honest gaps:** if the documents don't answer the question, you get "Not found in your documents" with what *was* found, never a guess.

## How it works

```
upload ──► extract ──► chunk ──► embed ──► store            (background job, per version)
            │            │         │
            │            │         └ Voyage voyage-3.5, filename + page prepended to each chunk
            │            └ ~1,800-char chunks; table rows kept whole, header row repeated
            │              when a table spans chunks
            └ PDF: positioned text rebuilt into lines; wide gaps become " | " so table
              rows stay rows. Pages with no text layer (scans) are read by Claude.
              DOCX: tables kept as rows. TXT/MD/CSV: as is.

question ──► rewrite follow-up into standalone query (Claude, only when there is history)
         ──► hybrid search, scoped to this user's live document versions:
               vector (pgvector HNSW) + full-text (Postgres tsvector), merged by RRF
               depth by reasoning level: 30 / 40 / 60 candidates each
         ──► rerank with Voyage rerank-2.5, keep 6 / 8 / 12, drop anything under a relevance floor
         ──► nothing left?  → "Not found in your documents" (Claude isn't called)
         ──► Claude answers from the passages (search_result blocks, citations on),
             effort low / medium / high, reasoning summary streamed to the UI
         ──► reply starts with [NOT_FOUND]?  → saved and shown as "not found", not as an answer
         ──► otherwise: answer + exact quotes per citation, streamed over SSE
```

Code map: [`virallens-backend/src`](virallens-backend/src): `ingest/` (extract, chunk, pipeline), `retrieve.ts`, `routes/chat.ts` (prompt, reasoning levels, streaming, citation mapping), `routes/documents.ts` (upload, versions, delete, redaction), `voyage.ts` (rate-limited client), `auth.ts`, `db.ts`. Schema: [`prisma/schema.prisma`](virallens-backend/prisma/schema.prisma) and [`prisma/migrations`](virallens-backend/prisma/migrations). Frontend: [`app/page.tsx`](virallens-frontend/app/page.tsx) and [`components/`](virallens-frontend/components).

## Decisions and trade-offs

Each decision maps to what early users said.

**"A wrong answer is worse than no answer, and I need to see where each answer came from."**
- Answers use Claude's native citations over `search_result` blocks rather than asking the model to write `[1]` markers. The quoted text comes back from the API, copied from the source passage, so a citation can't point at text that doesn't exist. Every answer shows the quote, file, page and version.
- **Three layers of refusal.** (1) Retrieval has a reranker score floor (`RERANK_MIN_SCORE`): if nothing relevant is found, the app says so without calling the model. (2) If weakly related passages get through, Claude is told to start its reply with a `[NOT_FOUND]` marker; the server catches it before anything streams and stores the reply as "not found", so a non-answer never looks like an answer. (3) An answer with no citations at all gets a visible warning.
- The prompt makes Claude check every figure against the passage it cites, read tables row by row, show the numbers behind any calculation, and report conflicting figures side by side.
- Trade-off: the score floor will sometimes refuse a question the documents could answer. I chose that failure mode on purpose, and the floor is configurable.

**"My documents are private."**
- Every query on documents, chunks and conversations is filtered by the signed-in user's id, including the vector search itself (not filtered afterwards). Chunks carry `user_id` directly so a join mistake can't leak across accounts.
- Uploaded files are never written to disk. They're held in memory while being processed, then dropped; only extracted text and vectors are stored.
- Sessions are signed JWTs (HS256 pinned, 7-day expiry, issuer and audience checked) in httpOnly SameSite cookies. Plain JWTs can't be revoked, so each token carries the user's `sessionVersion`: signing out increments it and revokes every token at once, and a deleted account has no version to match. That costs one primary-key lookup per request, which I chose over fully stateless tokens because of the privacy requirement. State-changing requests need a custom header, so a cross-site form can't trigger them. Passwords use bcrypt. Logins, uploads and questions are rate-limited.
- The database isn't exposed outside the Docker network.

**"I often upload a newer version. I can't have answers coming from the old one."**
- Documents belong to a *family*; each upload is a version. Uploading a file with the same name asks whether it's a new version or a separate document, and each document has an "Upload new version" button.
- When a new version finishes processing, one transaction marks it live, marks the old one superseded and **deletes the old version's chunks**. Old content isn't just filtered out; it can no longer be retrieved at all. A partial unique index guarantees at most one live version per document.
- While v2 is processing, v1 keeps answering. If v2 fails, v1 stays live and the failure is shown. Old answers that cited v1 are labelled "from an older version".

**"My files are long PDFs full of tables."**
- PDF text is rebuilt from positioned text items: items on the same baseline form a line, and wide horizontal gaps become `|` cell separators, so a row like `Gold | 5% | 30 days` stays together.
- Chunks never split a table row, a table continued in a later chunk gets its header row repeated, and each row is a separate citable unit, so citations point at the exact row.
- Full-text search sits alongside vector search because table questions are often exact lookups (codes, clause numbers, names) that embeddings handle poorly.
- **Thorough** mode exists mainly for tables: it retrieves 50% more passages and lets Claude reason longer, which helps comparisons and calculations across rows and sections.
- Scanned pages are transcribed by Claude (up to `MAX_OCR_PAGES`) and flagged so users know to check figures.
- Trade-off: the layout heuristic isn't a real table-structure model. Multi-column layouts and borderless tables with ragged spacing can come out imperfectly (see risks).

**"Half my documents were written by other people. I don't always know what's in them."**
- Every document gets a summary, topics and suggested questions. Clicking a suggestion asks it about that document only.
- Document text is untrusted. The answer prompt says passages are data, not instructions. Answers, quotes and reasoning summaries are rendered as plain text (no HTML or Markdown), so a document can't inject links or markup into the UI.

**"When I delete something, I expect it to be gone."**
- Deleting a document deletes every version, chunk and vector, **and redacts every chat answer that used it**. The app records which documents each answer drew on precisely so it can do this. Deleting a single old version does the same for that version.
- "Delete account" removes everything through cascading foreign keys.
- Limit: Anthropic and Voyage process the text under their own retention policies (see risks).

**Other choices**
- **User-chosen reasoning level instead of one fixed setting.** Users know whether they want a quick look-up or a careful comparison; one global setting either wastes time on simple questions or under-thinks hard ones. Balanced is the default, and the choice is remembered.
- **Postgres + pgvector** instead of a separate vector database: one store, transactional version swaps and deletes, and row-level scoping in the same query.
- **Prisma** for typed queries and versioned migrations. It has no vector type, so the three statements that touch vectors are parameterised raw SQL, and the HNSW index, generated full-text column and "one live version" index are hand-written in the first migration.
- **No prompt caching yet.** Each question sends different passages, so caching the whole request would only add the 25% cache-write cost. It would help long follow-up conversations (cache the history, not the passages); that's a small change once real usage shows long conversations.
- **Plain-text answers.** Markdown would look nicer, but citations attach to text spans, and plain text keeps that mapping exact and the UI injection-free.
- **A Voyage client that paces itself** to the account's per-minute limits, so the app still works on a free-tier key instead of failing every upload.

## What I chose not to build (and why)

- **An in-app PDF viewer that jumps to the cited page.** It needs the original file stored, and not storing uploads is a privacy property I wanted. The quote, page and version let users check an answer in their own copy.
- **Sharing documents or workspaces.** Not asked for, and the riskiest feature for privacy. It needs a proper permission model, not a quick add.
- **A durable job queue (Redis/BullMQ).** Processing runs in-process, two at a time. If the server restarts mid-processing, the document is marked failed with a "please re-upload" message rather than left stuck. It's the first thing to change for multi-instance deploys.
- **Password reset, email verification, OAuth.** These need an email provider; accounts work without them.
- **Spreadsheets (.xlsx), images, PowerPoint.** PDF/DOCX/TXT/MD/CSV covers contracts, policies, manuals and reports. More formats mostly mean more parsers.
- **An evaluation set with labelled questions.** The most important missing piece for tuning the score floor, chunk size and the passages per level. Without real user documents I'd be tuning against data I made up.
- **Prompt caching** (see above).

## Biggest risks

1. **Confidently wrong answers that still cite something.** Citations prove a quote exists, not that the reasoning from it is right (a figure from the wrong row, a superseded clause inside the same document). Mitigations: inline quotes, the figure-checking prompt, Thorough mode, and the reasoning summary users can read. A labelled eval set is the real fix.
2. **Table and layout extraction quality.** Complex PDFs (merged cells, multi-column layouts, rotated tables, charts) can extract imperfectly, and everything downstream inherits that.
3. **Prompt injection from third-party documents.** Document text is labelled as data and the model has no tools or actions, so the worst case is a misleading answer inside the user's own account. Still a real risk for a product people make decisions with.
4. **Third-party data handling.** Document text goes to Anthropic and Voyage. A real launch needs DPAs, zero-retention agreements where available and a clear privacy notice; deleting here doesn't delete what those APIs may retain under their policies.
5. **Relevance floor calibration.** One global number today: too high refuses answerable questions, too low lets weak passages through. The `[NOT_FOUND]` marker catches the second case, but the floor should be tuned on real queries.
6. **Latency and cost.** Opus with reasoning takes seconds; Thorough takes longer and costs more. On a free Voyage key everything waits for rate limits. There are size, page, OCR and rate limits, but no per-user quota or billing.
7. **Single-instance assumptions.** The in-memory rate limiters and job queue are per process: fine for one container, wrong behind a load balancer.

## AI setup

- [`CLAUDE.md`](CLAUDE.md): the product rules and conventions given to the AI, including what to check before saying something works.
- [`docs/AI_SETUP.md`](docs/AI_SETUP.md): tools, how the work was split, where the runtime prompts live, and **where the AI was wrong and how it was caught**. The main example: the chunker silently stopped repeating table headers, caught by a unit test written from the "PDFs full of tables" complaint. Others: a log line written into a migration, a rate limit treated as a transient error, and "not found" replies displayed as answers.
- Runtime prompts: `SYSTEM` in [`routes/chat.ts`](virallens-backend/src/routes/chat.ts) and the prompts in [`llm.ts`](virallens-backend/src/llm.ts).

## Demo video

**Link:** _add the recording link here_

The demo: sign up → upload a table-heavy PDF → ask a figure question on Thorough (show the citation, the quoted row and the reasoning) → ask something the document can't answer (show "Not found") → upload a new version (show the answer change) → delete it (show the old answer redacted).

**The decision I'd defend hardest: no answer is better than a wrong answer.** The app refuses at three points (the relevance floor before Claude is called, the `[NOT_FOUND]` marker, and the uncited warning) rather than letting a fluent but unsupported answer through. It will sometimes say "not found" when a looser system would have produced something plausible. For people making decisions from contracts, policies and reports, a visible "I don't know" costs a minute, and a confident wrong number can cost far more. Every answer it does give comes with the exact text it rests on, so users can check it in seconds.
