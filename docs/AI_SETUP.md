# AI setup

## Tools and how the work was split
- **Claude Code** (VS Code extension, Claude Opus 5.5) wrote the code, ran the checks and drove the app end to end: Docker builds, `curl` against the API, and a headless browser for screenshots.
- **I made the product decisions** and steered: Claude for answers, Voyage for embeddings, Docker Compose to run it, one repo, Prisma instead of hand-written SQL, JWT sessions, the redesign, user-selectable reasoning levels, and the rules in CLAUDE.md. I reported what I saw when things broke ("just showing loading", "unable to upload") and reviewed the results.
- **[`CLAUDE.md`](../CLAUDE.md)** holds the product rules and conventions every AI session must follow, including the checks to run before claiming something works. It grew as the build went on: each real mistake below added a line to it.

## Main prompts
The runtime prompts are part of the product and live in the code:
- **Answering:** `SYSTEM` in [`virallens-backend/src/routes/chat.ts`](../virallens-backend/src/routes/chat.ts). It answers only from search results, cites every claim, starts with `[NOT_FOUND]` when the results don't answer the question, checks figures against the cited passage and reads tables row by row, surfaces conflicts, and treats documents as data.
- **Summaries, follow-up query rewriting and scanned-page transcription:** [`virallens-backend/src/llm.ts`](../virallens-backend/src/llm.ts).

## One place the AI was wrong, and how I caught it

**The bug.** The chunker is supposed to repeat a table's header row whenever a table continues into a new chunk, so a retrieved row like `Item 57 | 171 units | warehouse 2` always comes with its column names. The first version checked "does the new chunk already contain a row from this table?" and skipped the header if so. But every new chunk starts with an *overlap* copied from the end of the previous chunk, and with tables that overlap is table rows. So the check always found a row and the header was **never** repeated, which is exactly the case the feature existed for. The code read correctly and typechecked.

**How it was caught.** A unit test that builds a 120-row table, chunks it, and asserts that every chunk after the first contains the header row (`test/ingest.test.ts`, "chunkPages repeats a table's header row…"). It failed on chunk 1. The fix: when the overlap starts mid-table, put that table's header in front of it, and check for the header row itself rather than "any row from this table".

**Lesson.** Requirements that come from a specific user complaint ("my PDFs are full of tables") get a test that reproduces the complaint, because plausible-looking code is exactly where these bugs hide.

## Other places the AI was wrong
- **A log line inside a database migration.** While generating the first migration, the AI redirected the tool's stderr into the SQL file, so `Loaded Prisma config from prisma.config.ts.` became the first line of `migration.sql`. The API container crash-looped and the web app sat on "Loading…". Caught by reading the container logs (Postgres error 42601, Prisma P3009). Fixed the file, tested it on a scratch database, and made the frontend show an error with a retry button. CLAUDE.md now says never to redirect stderr into a migration.
- **Treating a hard limit as a transient error.** Uploads failed with "service busy". The AI's first fix was longer retries, but the Voyage account (no payment method) allowed 10K tokens a minute and each request was about 30K, so no retry could succeed. Caught by reading the exact error text in the logs. The real fix was a client that sizes batches and paces requests to the account's limits.
- **"Not found" answers shown as answers.** Claude correctly replied "the documents don't say who the CEO is", but the app displayed it as a normal answer, because loosely related passages had passed the score floor. Caught in an end-to-end run with a deliberately unanswerable question (CLAUDE.md requires one). Fixed with the `[NOT_FOUND]` marker and unit tests.
- **A React state race.** Clicking a suggested question set the document filter and sent the question in the same click, so the request used the old filter. Caught while reading the code during the redesign.
