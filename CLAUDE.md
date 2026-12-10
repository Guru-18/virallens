# CLAUDE.md

Instructions for AI coding assistants working in this repo.

## What this is
A chat-with-your-documents app (RAG). `virallens-backend/` is an Express 5 + TypeScript API; `virallens-frontend/` is Next.js 16 + Tailwind 4. Postgres + pgvector holds everything. Claude answers; Voyage embeds and reranks.

## Non-negotiable product rules
These come from user research. Don't weaken them to make something easier.
1. **No answer is better than a wrong answer.** Answers come only from retrieved passages, with citations. Keep the reranker score floor, the "not found" path that skips Claude when nothing relevant is retrieved, and the `[NOT_FOUND]` marker that turns Claude's "the documents don't say" replies into `no_answer` messages. Never let the model answer from general knowledge.
2. **Privacy.** Every SQL query touching `documents`, `chunks`, `conversations` or `messages` must be scoped by `user_id` (directly or through an owned parent). Check this in every review. Uploaded files are never written to disk.
3. **Versions.** Only `status = 'ready'` documents are searchable, and a superseded version's chunks are deleted in the same transaction that makes the new version ready.
4. **Delete means gone.** Deleting a document or a version removes its chunks and redacts answers derived from it (via `message_sources`, which deliberately has no foreign key to `documents` so the links survive until redaction runs).
5. **Document text is untrusted.** Never put it anywhere it could be interpreted as instructions or markup without labelling it as data. Answers, quotes, summaries and reasoning summaries are rendered as plain text, never HTML or Markdown.

## How answering works (keep these in step)
- `routes/chat.ts` owns the answer prompt (`SYSTEM`), the reasoning levels and the citation mapping. Retrieval is `retrieve.ts`.
- Reasoning levels: the client sends `effort` (`low` | `medium` | `high`). `DEPTH` in `chat.ts` maps each to retrieval depth (candidates per search, passages kept after reranking: 30/6, 40/8, 60/12) and the same value goes to `output_config.effort`. If you change one, update the UI labels in `components/Reasoning.tsx`, the README and the guide.
- Opus 5.5 can't disable thinking. The answer call uses `thinking: { type: "adaptive", display: "summarized" }`; summaries stream to the browser as `thinking` events and are saved as `content.reasoning`.
- The `[NOT_FOUND]` marker: the server buffers the first characters of the stream to detect it, never streams a not-found reply as an answer, and `buildAnswer` strips it. If you edit the prompt's not-found rule, keep the marker text identical to `NOT_FOUND_MARK` and keep the unit tests passing.
- Prompt caching is intentionally not used (passages differ per question). If you add it, put the breakpoint at the end of the conversation history, never after the passages.

## Conventions
- Backend is ESM: relative imports end in `.js`. Run with `tsx`; `npm run typecheck` and `npm test` must pass.
- Data access goes through Prisma (`src/db.ts` exports `prisma`). Schema: `virallens-backend/prisma/schema.prisma`. Migrations are applied with `prisma migrate deploy` on startup.
- Prisma can't express pgvector, so vector insert/search and full-text search are raw SQL (`$queryRaw`/`$executeRaw` tagged templates, never the `Unsafe` variants). In raw SQL, compare enum columns to literals (`status = 'ready'`), not parameters.
- New migrations: `npm run db:new-migration -- --name x`, then **review the SQL**. Never redirect a tool's stderr into a migration file (a stray log line once broke startup). The init migration's hand-written parts (marked `HAND-WRITTEN`: vector extension, HNSW index, generated `tsv` column, GIN index, partial unique index on ready documents) must never be dropped by a generated migration.
- Interactive `prisma.$transaction` defaults to a 5s timeout. Pass a longer `timeout` for work that inserts many rows.
- Claude calls use `@anthropic-ai/sdk` with the model from `config.ANSWER_MODEL` (default `claude-opus-5-5`) and server-side refusal fallbacks. Don't hardcode other models. A refusal is saved as `no_answer`.
- Voyage calls go through `src/voyage.ts` only. It paces requests to the account's per-minute limits and drops to 3 RPM / 10K TPM automatically for accounts without a payment method. Don't add direct `fetch` calls to Voyage elsewhere.
- User-facing errors are plain sentences saying what happened and what to do next.
- Frontend: read `virallens-frontend/node_modules/next/dist/docs/` before using a Next.js API. Version 16 differs from older versions.
- Frontend design: use the `ink-*` (navy) and `accent-*` (orange) theme colours from `app/globals.css`, icons from `components/icons.tsx` (no icon package), and keep the `prefers-reduced-motion` rule for any new animation. React state set in a click handler isn't visible until the next render: pass values directly (see `send(q, only)` in `app/page.tsx`).
- No secrets in the repo. Config comes from env (`src/config.ts` validates it). Never print API keys or `JWT_SECRET`.

## Before saying something works
- Run backend `npm run typecheck && npm test`, and frontend `npx tsc --noEmit && npm run lint && npm run build`.
- For retrieval or prompt changes, test against a real document with tables, ask a question it can answer (check the figure and the citation), and ask one it *cannot* answer: it must come back as `no_answer` ("Not found in your documents"), not as an answer.
- For UI changes, look at the result in a browser (desktop and a phone-width viewport), not only the type check.
- End-to-end tests use a throwaway account and delete it afterwards.
