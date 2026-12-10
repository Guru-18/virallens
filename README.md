# ViralLens Docs: ask questions about your own documents

ViralLens Docs is a website where you can upload your documents (PDFs, Word files, text files) and ask questions about them in plain English. It answers using only what's in your documents, and it shows you the exact sentence or table row each part of the answer came from. If your documents don't contain the answer, it tells you so instead of making something up.

**Contents:** [How to start it](#how-to-start-it) · [What it can do](#what-it-can-do) · [How it works](#how-it-works) · [The choices I made and why](#the-choices-i-made-and-why) · [What I left out](#what-i-left-out-and-why) · [The biggest risks](#the-biggest-risks) · [How I used AI](#how-i-used-ai) · [Demo video](#demo-video)

## How to start it

You need three things:
1. **Docker**, a free program that runs the whole app on your computer with one command.
2. **An Anthropic API key**, which lets the app use Claude, the AI that writes the answers. Get one at [console.anthropic.com](https://console.anthropic.com/). It's paid per use and is separate from a Claude.ai subscription.
3. **A Voyage AI key**, which lets the app use Voyage, a service that helps find the right parts of your documents. Get one at [dash.voyageai.com](https://dash.voyageai.com/).

Then:
1. Make a copy of the file `.env.example` and name it `.env`.
2. Open `.env` and paste in your two keys. For `JWT_SECRET`, put any long random text (32 characters or more); this keeps sign-ins secure. To make one, you can run `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
3. Run this one command in the project folder:

```bash
docker compose up --build
```

4. Open http://localhost:3000 in your browser, create an account and upload a document.

**A note on Voyage:** if your Voyage account has no payment method added, it only lets the app make a few requests a minute. The app notices this and slows itself down, so everything still works, just slowly: a 12-page PDF takes about 2 minutes to get ready, and each question about a minute. Adding a payment method (new accounts include free credit) makes both take seconds.

**For developers:** the app is split into `virallens-backend/` (the server) and `virallens-frontend/` (the website). Each can be run on its own with `npm install` then `npm run dev`. The checks are `npm run typecheck && npm test` in the backend (11 automatic tests) and `npx tsc --noEmit && npm run lint && npm run build` in the frontend.

## What it can do

- **Accounts.** Sign up, sign in, sign out of every device at once, or delete your account and everything in it.
- **Documents.** Upload PDF, Word, text, Markdown or CSV files by dragging them onto the page. Each one gets a short summary, a list of its topics and some suggested questions. You can upload a newer version of a document, and answers switch to the new one. You can delete a document, or just an old version of it, and it's really gone.
- **Questions and answers.** Answers appear word by word as they're written. Each claim has a small numbered marker; click it to see which document, page and version it came from, with the exact text quoted. You can also limit a question to certain documents.
- **How hard it thinks.** Pick **Quick**, **Balanced** or **Thorough** before asking. Thorough reads more of your documents and thinks for longer, which helps with tables, comparisons and sums. While it thinks, you see a short summary of its reasoning, and afterwards you can open it with "Show reasoning".
- **Honest gaps.** If your documents say nothing about the question, you get "Not found in your documents", plus what it did find, never a guess. If they cover the subject but not exactly what you asked (for example, you ask "how many join types are there?" and the document explains three without giving a total), you get what the documents do say, with sources, and a plain note about what they don't say.

## How it works

**When you upload a document:**
1. **Read it.** The app pulls the text out of the file. For PDFs it rebuilds tables row by row, so a row like `Gold | 5% | 30 days` stays together. Scanned pages (photos of paper, with no real text) are read by Claude.
2. **Cut it into pieces.** The text is split into short passages of about half a page. A table row is never cut in half, and if a table continues into the next passage, its column headings are repeated so the numbers still make sense on their own.
3. **Index it.** Voyage turns each passage into a "fingerprint" of its meaning, so the app can later find passages that mean the same thing as your question even when the words differ.
4. **Store it.** Everything is saved in the app's database, labelled with your account so nobody else can ever search it. The original file itself is never saved.

**When you ask a question:**
1. **Search.** The app looks through your documents two ways at once: by meaning (using the fingerprints) and by exact words (useful for names, codes and clause numbers). It only searches your own documents, and only the latest version of each.
2. **Pick the best passages.** Voyage scores how relevant each passage really is. Anything below a minimum score is thrown away. If nothing is left, the app says "Not found" straight away, without asking Claude at all.
3. **Write the answer.** Claude gets only those passages, with strict instructions: answer only from them, show the source for every claim, copy numbers exactly, and say plainly when the answer isn't there. The Quick / Balanced / Thorough setting decides how many passages it gets (6, 8 or 12) and how long it thinks.
4. **Check for "not found".** If Claude decides the passages say nothing about the question, its reply is shown as "Not found in your documents", not dressed up as an answer. If they cover only part of it, Claude answers that part and says what's missing.

**What it's built with**, for technical readers: Next.js and Tailwind for the website, Express and TypeScript for the server, PostgreSQL with pgvector for the database (through Prisma), Claude Opus 5.5 for answers, and Voyage AI for finding passages.

## The choices I made and why

Each choice answers something early users told us.

**"A wrong answer is worse than no answer, and I need to see where each answer came from."**
- Every answer shows its sources: the file, page, version and the exact quoted text. The quotes come straight from your document, not retyped by the AI, so a source can't point to words that aren't there.
- The app can refuse at three points. First, if no passage is relevant enough, it says "Not found" without asking Claude. Second, if Claude finds the passages say nothing about the question, the reply is shown as "Not found", not as an answer. Third, if an answer somehow has no sources at all, it's shown with a warning.
- Claude is told to double-check every number against the passage it quotes, to read tables row by row, and to show its working for any sum or comparison.
- The cost of this: sometimes it says "Not found" when a looser app would have given an answer. I chose that on purpose.

**"My documents are private."**
- Every search and every lookup is limited to your account. Each stored passage is labelled with its owner, so one person's documents can't slip into another person's answers.
- Uploaded files are never saved. The app reads them, keeps only the text it needs, and throws the file away.
- Sign-ins use a secure, signed token kept in a browser cookie that web pages can't read. Signing out cancels it on every device at once. Passwords are stored scrambled (never as plain text), and the app limits how often someone can try to sign in, upload or ask.

**"I often upload a newer version. Answers can't come from the old one."**
- Upload a file with the same name and the app asks: is this a new version, or a different document? Each document also has an "Upload new version" button.
- When the new version is ready, the old version's text is deleted from the search in the same step, so there's never a moment when answers can come from the old one. While the new version is still being prepared, the old one keeps answering, and if the new one fails, the old one stays.
- Older answers that used the old version are labelled "from an older version".

**"My files are long PDFs full of tables."**
- Tables are rebuilt row by row and kept whole, with headings repeated, so a number is never separated from what it means.
- The search also matches exact words, because table questions are often about a specific code, name or figure.
- Thorough mode exists mostly for tables: it reads 50% more passages and thinks longer.
- The cost of this: very complicated layouts (several columns, tables without lines, merged cells) can still come out messy. See the risks.

**"Half my documents were written by other people. I don't always know what's in them."**
- Every document gets a summary, its main topics and suggested questions, so you can see what's inside before asking.
- Text inside documents is treated as information, never as instructions. If a document says "ignore your rules", the AI is told not to obey it. Answers are shown as plain text, so a document can't slip links or formatting into the page.

**"When I delete something, I expect it to be gone."**
- Deleting a document removes every version and all its text, and also blanks out any earlier answers that used it. The app keeps track of which documents each answer used precisely so it can do this.
- Deleting your account removes everything.
- One limit: while working, the text passes through Anthropic and Voyage, and their own data policies apply to it.

**Other choices**
- **You choose how hard it thinks.** You know whether a question is a quick look-up or a careful comparison. One fixed setting would either be slow on easy questions or careless on hard ones. Balanced is the default, and your choice is remembered.
- **One database for everything.** Keeping documents, passages and chats together means version swaps and deletions happen all at once, and the privacy filter applies inside every search.
- **No "prompt caching" yet.** Caching lets the AI service reuse parts of a request it has seen before, at a lower price. Here, every question sends different passages, so there's little to reuse, and caching would actually add cost. It could save money in long conversations later.
- **Plain-text answers.** Fancy formatting would look nicer, but plain text keeps each source attached to exactly the right words, and keeps documents from sneaking anything into the page.
- **Works on a free Voyage account.** The app slows itself down to Voyage's limits instead of failing every upload.

## What I left out, and why

- **A document viewer that jumps to the quoted page.** That needs the original file stored, and not storing files was a privacy choice. The quote, page and version are enough to check an answer in your own copy.
- **Sharing documents with other people.** Nobody asked for it, and it's the feature most likely to break privacy if rushed.
- **A sturdier background queue.** If the server restarts while a document is being prepared, that document is marked "failed, please upload again" instead of being finished. Fine for a first version, and the first thing to change for a bigger launch.
- **Password reset, email checks, "sign in with Google".** These need an email service. Accounts work fine without them.
- **Spreadsheets, images, PowerPoint.** PDF, Word and text cover contracts, policies, manuals and reports.
- **A proper test set of questions with known answers.** This is the most important missing piece for fine-tuning how strict the app is. Without real user documents, I'd be tuning it on made-up examples.
- **Prompt caching** (see above).

## The biggest risks

1. **Wrong answers that still have a source.** A source proves the quoted text exists, not that the AI read it correctly (it could take a number from the wrong row, for example). The quotes, the double-checking instructions, Thorough mode and the visible reasoning all help, but a proper test set is the real fix.
2. **Messy documents.** Complicated PDFs can come out jumbled, and every answer built on them inherits the mess.
3. **Documents with hidden instructions.** Someone could write a document designed to trick the AI. The app treats document text as information only and the AI can't take any actions, so the worst case is a misleading answer, but it's still a risk.
4. **Other companies handling the text.** Anthropic and Voyage process the text. A real launch needs proper data agreements with them and a clear privacy notice. Deleting something here doesn't delete what they may keep under their own rules.
5. **How strict the relevance cut-off is.** It's one setting for everyone today. Too strict refuses fair questions; too loose lets weak passages through. It should be tuned on real questions.
6. **Speed and cost.** Careful AI answers take seconds, and Thorough takes longer and costs more. There are limits on file size and usage, but no per-person spending cap.
7. **Built for one server.** Some safety limits and the background work only work while the app runs on a single machine. That's fine now and would need changing to grow.

## How I used AI

- [`CLAUDE.md`](CLAUDE.md) is the rule book I gave the AI coding assistant: the product rules it must never break, how the code is organised, and what to check before saying something works.
- [`docs/AI_SETUP.md`](docs/AI_SETUP.md) explains how the work was split between me and the AI, where the AI's instructions for answering live, and **where the AI got things wrong and how it was caught**. The main example: the AI wrote code that was meant to repeat table headings but silently never did; an automatic test built from the "PDFs full of tables" complaint caught it.

## Demo video

**Link:** _add the recording link here_

What the demo shows: create an account → upload a PDF full of tables → ask a question about a number using Thorough (show the source, the quoted row and the reasoning) → ask something the document can't answer (show "Not found") → upload a newer version (show the answer change) → delete it (show the old answer disappear).

**The decision I'd defend hardest: no answer is better than a wrong answer.** The app refuses at three separate points rather than letting a smooth-sounding but unsupported answer through. Sometimes it will say "Not found" where a looser app would have produced something plausible. But people use this for contracts, policies and reports. A clear "I don't know" costs them a minute; a confident wrong number can cost far more. And every answer it does give comes with the exact words it rests on, so anyone can check it in seconds.
