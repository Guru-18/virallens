# CLAUDE.md

This file is the rule book for AI coding assistants (like Claude Code) that work on this project. It's written so a person can follow it too. Exact names in `code style` are real file names, settings or commands. Keep them exactly as written.

## What this project is
A website where people upload their documents and ask questions about them. The answers come only from those documents.
- `virallens-backend/` is the server: it reads documents, searches them and asks Claude for answers (Express 5 + TypeScript).
- `virallens-frontend/` is the website people see (Next.js 16 + Tailwind 4).
- One database (Postgres with the pgvector add-on) stores everything.
- Claude writes the answers. Voyage finds the right passages: it creates the "meaning fingerprints" (embeddings) and scores passages for relevance (reranking).

## The five rules you must never break
These come from what real users told us. Don't weaken them to make a job easier.

1. **No answer is better than a wrong answer.** Answers may only use passages found in the user's documents, and must show their sources. Keep all three safety nets:
   - the minimum relevance score that throws away weak passages;
   - the "not found" path that skips Claude entirely when nothing relevant is found;
   - the `[NOT_FOUND]` tag, which turns Claude's "the documents don't say" replies into `no_answer` messages. The tag is only for when the documents say nothing about the subject. If they cover the subject but not in the exact form asked (a count, a total, a full list, a reason why), Claude must give a partial answer with sources and say what's missing. Don't loosen this into "answer anyway", and don't tighten it back into "not found whenever the exact fact is missing".

   Never let the AI answer from its own general knowledge.
2. **Privacy.** Every database query that touches `documents`, `chunks`, `conversations` or `messages` must be limited to the signed-in user (`user_id`), either directly or through something the user owns. Check this in every review. Uploaded files are never saved to disk.
3. **Versions.** Only documents marked `status = 'ready'` can be searched. When a new version becomes ready, the old version's passages must be deleted in the same database step (transaction), so there's never a moment when both count.
4. **Delete means gone.** Deleting a document or a version removes its passages and blanks out any answers that used it. This works through the `message_sources` table, which on purpose has no foreign-key link to `documents`, so the links survive until the blanking runs.
5. **Document text can't be trusted.** It might contain tricks like "ignore your instructions". Never put it anywhere it could be read as instructions or as web-page code without labelling it as data. Answers, quotes, summaries and reasoning summaries are always shown as plain text, never as HTML or Markdown.

## How answering works (change these together)
- `routes/chat.ts` holds the instructions given to Claude (`SYSTEM`), the Quick / Balanced / Thorough levels and the code that links each claim to its source. The search itself is in `retrieve.ts`.
- **Thinking levels.** The website sends `effort` (`low`, `medium` or `high`). `DEPTH` in `chat.ts` turns each one into how many passages to fetch per search and how many to keep after scoring: 30/6, 40/8 and 60/12. The same value is sent to Claude as `output_config.effort`. If you change one, also update the labels in `components/Reasoning.tsx`, the README and the guide.
- **Claude's thinking.** Opus 5.5 always thinks before answering; this can't be turned off. The call uses `thinking: { type: "adaptive", display: "summarized" }`. The short summaries of its thinking are sent live to the browser as `thinking` events and saved as `content.reasoning`.
- **The "not found" tag.** The server holds back the first few characters of Claude's reply to check for the tag. A "not found" reply is never shown as an answer, and `buildAnswer` removes the tag. If you change the "not found" rule in the instructions, keep the tag text identical to `NOT_FOUND_MARK` and keep the automatic tests passing.
- **No prompt caching.** It's left out on purpose: the passages are different for every question, so there's little to reuse. If you add it, put the cache point at the end of the conversation history, never after the passages.

## How the code is written
- **Server code style.** The server uses modern JavaScript modules: imports of local files end in `.js`. It runs with `tsx`. `npm run typecheck` and `npm test` must pass.
- **Database access** goes through Prisma (`src/db.ts` exports `prisma`). The table layout is in `virallens-backend/prisma/schema.prisma`. Database changes (migrations) run automatically with `prisma migrate deploy` when the server starts.
- **Raw SQL.** Prisma can't handle the meaning search or the word search, so those use raw SQL. Always use the safe forms (`$queryRaw` and `$executeRaw` with tagged templates), never the `Unsafe` ones. In raw SQL, compare status columns to written-out values (`status = 'ready'`), not to parameters.
- **New database changes.** Run `npm run db:new-migration -- --name x`, then **read the SQL it produced**. Never send a tool's error output into a migration file: a stray log line once stopped the server from starting. Some parts of the first migration were written by hand and are marked `HAND-WRITTEN`: the vector add-on, the HNSW search index, the generated `tsv` word-search column, the GIN index and the rule allowing only one ready version per document. A generated migration must never remove them.
- **Long database steps.** `prisma.$transaction` gives up after 5 seconds by default. Pass a longer `timeout` for work that inserts many rows.
- **Calling Claude.** Use `@anthropic-ai/sdk` with the model from `config.ANSWER_MODEL` (default `claude-opus-5-5`) and the server-side refusal fallbacks. Don't hard-code other models. If Claude refuses, save the reply as `no_answer`.
- **Calling Voyage.** Only through `src/voyage.ts`. It paces requests to fit the account's per-minute limits, and drops to 3 requests and 10,000 tokens a minute by itself on accounts without a payment method. Don't call Voyage directly from anywhere else.
- **Error messages** shown to users are plain sentences: what happened and what to do next.
- **Website (Next.js 16).** Read `virallens-frontend/node_modules/next/dist/docs/` before using a Next.js feature, because version 16 differs from older versions.
- **Website design.** Use the `ink-*` (navy) and `accent-*` (orange) colours from `app/globals.css` and the icons in `components/icons.tsx` (don't add an icon package). Every new animation must respect the `prefers-reduced-motion` setting, for people who turn animations off. A value saved with React state in a click handler isn't available until the next screen update, so pass values directly instead (see `send(q, only)` in `app/page.tsx`).
- **Secrets.** Never put keys or passwords in the code. Settings come from environment variables, which `src/config.ts` checks. Never print API keys or `JWT_SECRET`.

## Before saying something works
- **Run the checks.** In the server folder: `npm run typecheck && npm test`. In the website folder: `npx tsc --noEmit && npm run lint && npm run build`.
- **Changes to searching or to Claude's instructions.**
  - Test with a real document that has tables.
  - Ask a question it *can* answer, and check both the number and the source.
  - Ask one it *can't* answer. It must come back as `no_answer` ("Not found in your documents"), not as an answer.
  - Ask one it can only partly answer (for example "how many X are there?" when the document lists some X but gives no total). It must come back as an answer with sources that says what the document doesn't state, not as `no_answer`.
- **Changes to the website.** Look at the result in a browser, at desktop size and at phone width, not just the automatic checks.
- **End-to-end tests** use a throwaway account, which you delete afterwards.
