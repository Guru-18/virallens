import assert from "node:assert/strict";
import { test } from "node:test";

// Modules read config at import time; give them harmless values (no network calls happen here).
process.env.DATABASE_URL ??= "postgres://test@localhost/test";
process.env.ANTHROPIC_API_KEY ??= "test";
process.env.VOYAGE_API_KEY ??= "test";
process.env.JWT_SECRET ??= "test-secret-test-secret-test-secret-123";

const { layoutPage, htmlToText, formatPages } = await import("../src/ingest/extract.js");
const { chunkPages, citableBlocks } = await import("../src/ingest/chunk.js");
const { buildAnswer } = await import("../src/routes/chat.js");

const item = (str: string, x: number, y: number, fontSize = 10) => ({
  str,
  x,
  y,
  width: str.length * fontSize * 0.5,
  height: fontSize,
  fontSize,
});

test("layoutPage keeps table rows on one line with cell separators", () => {
  const text = layoutPage([
    item("Quarterly results", 50, 700, 14),
    // header row, items deliberately out of order
    item("Revenue", 200, 660),
    item("Region", 50, 660),
    item("Margin", 350, 660),
    item("North", 50, 645),
    item("$4.2m", 200, 645.5), // slightly different baseline, same row
    item("12%", 350, 645),
  ]);
  assert.equal(text, "Quarterly results\n\nRegion | Revenue | Margin\nNorth | $4.2m | 12%");
});

test("layoutPage joins words of a sentence with single spaces", () => {
  const text = layoutPage([item("The", 50, 500), item("term", 69, 500), item("ends.", 92, 500)]);
  assert.equal(text, "The term ends.");
});

test("chunkPages repeats a table's header row when the table spans chunks", () => {
  const rows = Array.from({ length: 120 }, (_, i) => `Item ${i} | ${i * 3} units | warehouse ${i % 5}`);
  const pages = [{ page: 4, text: ["Inventory", "", "Item | Quantity | Location", ...rows].join("\n") }];
  const chunks = chunkPages(pages);
  assert.ok(chunks.length > 1, "expected the table to be split");
  for (const c of chunks.slice(1)) {
    assert.ok(c.content.includes("Item | Quantity | Location"), `chunk ${c.ord} lost the header`);
  }
  assert.ok(chunks.every((c) => c.pageStart === 4 && c.pageEnd === 4));
  // every row survives somewhere
  for (const r of rows) assert.ok(chunks.some((c) => c.content.includes(r)), r);
});

test("chunkPages tracks page ranges across pages", () => {
  const long = "Lorem ipsum dolor sit amet. ".repeat(40);
  const chunks = chunkPages([
    { page: 1, text: long },
    { page: 2, text: long },
    { page: 3, text: long },
  ]);
  assert.equal(chunks[0]!.pageStart, 1);
  assert.equal(chunks.at(-1)!.pageEnd, 3);
});

test("citableBlocks splits table rows into separately citable units", () => {
  assert.deepEqual(citableBlocks("Intro para.\n\nA | B\n1 | 2\n\nOutro."), ["Intro para.", "A | B", "1 | 2", "Outro."]);
});

test("htmlToText converts docx tables to pipe rows", () => {
  const html = "<h1>Policy</h1><p>Rates below.</p><table><tr><th>Tier</th><th>Rate</th></tr><tr><td>Gold</td><td>5&amp;6%</td></tr></table>";
  assert.equal(htmlToText(html), "Policy\n\nRates below.\n\nTier | Rate\nGold | 5&6%");
});

test("formatPages collapses ranges", () => {
  assert.equal(formatPages([5, 1, 2, 3, 9]), "1-3, 5, 9");
});

test("buildAnswer numbers sources by first citation and keeps exact quotes", () => {
  const passage = (filename: string, page: number) => ({
    chunkId: "c",
    documentId: `d-${filename}`,
    familyId: `f-${filename}`,
    filename,
    version: 1,
    paged: true,
    pageStart: page,
    pageEnd: page,
    content: "",
    score: 0.9,
  });
  const cite = (i: number, text: string) => ({
    type: "search_result_location" as const,
    search_result_index: i,
    cited_text: text,
    source: "s",
    title: "t",
    start_block_index: 0,
    end_block_index: 1,
  });
  const out = buildAnswer(
    [
      { type: "text", text: "The notice period is 30 days", citations: [cite(1, "Notice: 30 days.")] },
      { type: "text", text: ", and renewal is automatic", citations: [cite(0, "Renews automatically."), cite(1, "Notice: 30 days.")] },
      { type: "text", text: ".", citations: null },
    ] as never,
    [passage("a.pdf", 2), passage("b.pdf", 7)],
    "q",
  );
  assert.equal(out.text, "The notice period is 30 days, and renewal is automatic.");
  assert.deepEqual(out.sources.map((s) => [s.n, s.filename, s.pageStart]), [
    [1, "b.pdf", 7],
    [2, "a.pdf", 2],
  ]);
  assert.deepEqual(out.segments[1]!.cites, [2, 1]);
  assert.deepEqual(out.sources[0]!.quotes, ["Notice: 30 days."]);
  assert.equal(out.uncited, false);
});

test("buildAnswer rebuilds multi-row quotes with line breaks", () => {
  const content = "Intro.\n\nPriority | Credit\nP1 | 10%\n\nOutro.";
  const out = buildAnswer(
    [
      {
        type: "text",
        text: "P1 earns a 10% credit.",
        citations: [
          {
            type: "search_result_location",
            search_result_index: 0,
            cited_text: "Priority | CreditP1 | 10%",
            source: "s",
            title: "t",
            start_block_index: 1,
            end_block_index: 3,
          },
        ],
      },
    ] as never,
    [{ chunkId: "c", documentId: "d", familyId: "f", filename: "a.pdf", version: 1, paged: true, pageStart: 1, pageEnd: 1, content, score: 1 }],
    "q",
  );
  assert.deepEqual(out.sources[0]!.quotes, ["Priority | Credit\nP1 | 10%"]);
});

test("buildAnswer flags replies that start with the not-found marker and strips it", () => {
  const out = buildAnswer(
    [
      { type: "text", text: "[NOT_FOUND] The documents don't say who the CEO is.", citations: null },
      { type: "text", text: " They only cover regional operations.", citations: null },
    ] as never,
    [],
    "who is the CEO",
  );
  assert.equal(out.notFound, true);
  assert.equal(out.text, "The documents don't say who the CEO is. They only cover regional operations.");
});

test("buildAnswer does not flag a normal answer as not found", () => {
  const out = buildAnswer([{ type: "text", text: "East revenue was 734.", citations: null }] as never, [], "east revenue");
  assert.equal(out.notFound, false);
  assert.equal(out.text, "East revenue was 734.");
});
