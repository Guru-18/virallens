import type { Page } from "./extract.js";

export type Chunk = { ord: number; pageStart: number; pageEnd: number; content: string };

type Block = { text: string; page: number; table: number | null; header: string | null };

const TARGET = 1800; // ~450 tokens: small enough to retrieve precisely, big enough to keep context
const MAX_BLOCK = 1200;
const OVERLAP = 300;

const isTableRow = (line: string) => line.includes(" | ");

/** Splits pages into paragraph and table-row blocks, remembering each table's header row. */
function toBlocks(pages: Page[]): Block[] {
  const blocks: Block[] = [];
  let tableId = 0;
  for (const { page, text } of pages) {
    let para: string[] = [];
    let table: number | null = null;
    let header: string | null = null;
    const flushPara = () => {
      if (para.length) for (const piece of splitLong(para.join("\n"))) blocks.push({ text: piece, page, table: null, header: null });
      para = [];
    };
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) {
        flushPara();
        table = null;
        continue;
      }
      if (isTableRow(line)) {
        flushPara();
        if (table === null) {
          table = ++tableId;
          header = line;
        }
        blocks.push({ text: line, page, table, header });
      } else {
        table = null;
        para.push(line);
      }
    }
    flushPara();
  }
  return blocks;
}

function splitLong(text: string): string[] {
  if (text.length <= MAX_BLOCK) return [text];
  const sentences = text.match(/[^.!?\n]+(?:[.!?]+|\n|$)/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > MAX_BLOCK) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
    while (cur.length > MAX_BLOCK * 1.5) {
      out.push(cur.slice(0, MAX_BLOCK).trim());
      cur = cur.slice(MAX_BLOCK);
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Packs blocks into ~TARGET-sized chunks with a little overlap. A table split across
 * chunks gets its header row repeated, so a row like "Q3 | 4.2 | 1.1" is never
 * retrieved without knowing what its columns mean.
 */
export function chunkPages(pages: Page[]): Chunk[] {
  const blocks = toBlocks(pages);
  const chunks: Chunk[] = [];
  let cur: Block[] = [];
  let size = 0;

  const render = (bs: Block[]) => {
    let s = "";
    bs.forEach((b, i) => {
      const prev = bs[i - 1];
      if (prev) s += prev.table !== null && prev.table === b.table ? "\n" : "\n\n";
      s += b.text;
    });
    return s;
  };

  const emit = () => {
    if (!cur.some((b) => b.text.trim())) return;
    chunks.push({
      ord: chunks.length,
      pageStart: Math.min(...cur.map((b) => b.page)),
      pageEnd: Math.max(...cur.map((b) => b.page)),
      content: render(cur),
    });
  };

  for (const b of blocks) {
    if (cur.length && size + b.text.length > TARGET) {
      emit();
      // Start the next chunk with overlap from the end of this one.
      const carry: Block[] = [];
      let carried = 0;
      for (let i = cur.length - 1; i >= 0; i--) {
        const c = cur[i]!;
        if (carried + c.text.length > OVERLAP) break;
        carry.unshift(c);
        carried += c.text.length;
      }
      // Overlap that starts mid-table needs that table's header in front of it.
      const first = carry[0];
      if (first && first.table !== null && first.header && first.text !== first.header) {
        carry.unshift({ ...first, text: first.header });
        carried += first.header.length;
      }
      cur = carry;
      size = carried;
    }
    // Continuing a table in a fresh chunk: repeat its header first.
    if (b.table !== null && b.header && b.text !== b.header && !cur.some((c) => c.table === b.table && c.text === b.header)) {
      const h: Block = { ...b, text: b.header };
      cur.push(h);
      size += h.text.length;
    }
    cur.push(b);
    size += b.text.length;
  }
  emit();
  return chunks;
}

/** Splits a chunk into citable units for Claude's search_result blocks (one paragraph or table row each). */
export function citableBlocks(content: string): string[] {
  return content
    .split(/\n{2,}/)
    .flatMap((para) => (para.split("\n").some(isTableRow) ? para.split("\n") : [para]))
    .map((s) => s.trim())
    .filter(Boolean);
}
