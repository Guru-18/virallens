import mammoth from "mammoth";
import { PDFDocument } from "pdf-lib";
import { extractTextItems, getDocumentProxy } from "unpdf";
import { config } from "../config.js";
import { transcribePdfPage } from "../llm.js";

export type Page = { page: number; text: string };
export type Extraction = { pages: Page[]; paged: boolean; warnings: string[] };

export class ExtractionError extends Error {}

export const SUPPORTED = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "text",
  "text/markdown": "text",
  "text/csv": "text",
} as const;

export function detectKind(filename: string, mime: string): "pdf" | "docx" | "text" | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (["txt", "md", "markdown", "csv"].includes(ext)) return "text";
  return (SUPPORTED as Record<string, "pdf" | "docx" | "text">)[mime] ?? null;
}

export async function extract(buf: Buffer, kind: "pdf" | "docx" | "text"): Promise<Extraction> {
  if (kind === "pdf") return extractPdf(buf);
  if (kind === "docx") return extractDocx(buf);
  return extractPlain(buf);
}

// ---------------------------------------------------------------------------
// PDF: rebuild lines from positioned text items, so table rows stay on one line
// with their cells separated by " | " instead of being scattered across lines.

type Item = { str: string; x: number; y: number; width: number; height: number; fontSize: number };

export function layoutPage(raw: Item[]): string {
  const items = raw.filter((i) => i.str.trim() !== "");
  if (!items.length) return "";
  items.sort((a, b) => b.y - a.y || a.x - b.x);

  type Line = { y: number; size: number; items: Item[] };
  const lines: Line[] = [];
  for (const it of items) {
    const size = it.fontSize || it.height || 10;
    // Items on the same baseline (within ~40% of the font size) belong to one line.
    const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, 0.4 * Math.min(size, l.size)));
    if (line) line.items.push(it);
    else lines.push({ y: it.y, size, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);

  const out: string[] = [];
  let prev: Line | undefined;
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let text = "";
    let end = -Infinity;
    for (const it of line.items) {
      const charW = (it.fontSize || line.size) * 0.5;
      const gap = it.x - end;
      if (text) {
        if (gap > charW * 2.5) text += " | "; // a wide gap is a column boundary
        else if (gap > charW * 0.15 && !text.endsWith(" ") && !it.str.startsWith(" ")) text += " ";
      }
      text += it.str;
      end = it.x + it.width;
    }
    text = text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    // A vertical gap noticeably bigger than the line height starts a new paragraph.
    if (prev && prev.y - line.y > Math.max(prev.size, line.size) * 1.8) out.push("");
    out.push(text);
    prev = line;
  }
  return out.join("\n");
}

async function extractPdf(buf: Buffer): Promise<Extraction> {
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(buf));
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (/password/i.test(msg)) throw new ExtractionError("This PDF is password-protected. Remove the password and upload it again.");
    throw new ExtractionError("This file could not be read as a PDF. It may be damaged.");
  }
  if (doc.numPages > config.MAX_PAGES) {
    throw new ExtractionError(`This PDF has ${doc.numPages} pages; the limit is ${config.MAX_PAGES}.`);
  }
  const { items } = await extractTextItems(doc);
  const pages: Page[] = items.map((pageItems, i) => ({ page: i + 1, text: layoutPage(pageItems) }));

  // Pages with (almost) no text layer are scans or images: have Claude read them.
  const warnings: string[] = [];
  const empty = pages.filter((p) => p.text.replace(/\s/g, "").length < 25);
  if (empty.length) {
    const toOcr = empty.slice(0, config.MAX_OCR_PAGES);
    const skipped = empty.slice(config.MAX_OCR_PAGES);
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    await mapLimit(toOcr, 4, async (p) => {
      try {
        const single = await PDFDocument.create();
        const [copied] = await single.copyPages(src, [p.page - 1]);
        single.addPage(copied!);
        const b64 = Buffer.from(await single.save()).toString("base64");
        const text = await transcribePdfPage(b64);
        if (text) p.text = text;
      } catch {
        skipped.push(p);
      }
    });
    if (skipped.length) {
      warnings.push(
        `${skipped.length} scanned page(s) could not be read and are not searchable: ${formatPages(skipped.map((p) => p.page))}.`,
      );
    }
    const ocred = toOcr.filter((p) => p.text.trim() && !skipped.includes(p));
    if (ocred.length) {
      warnings.push(
        `${ocred.length} page(s) had no text layer and were read from the image (${formatPages(ocred.map((p) => p.page))}). Check figures from these pages carefully.`,
      );
    }
  }
  if (!pages.some((p) => p.text.trim())) {
    throw new ExtractionError("No readable text was found in this PDF.");
  }
  return { pages, paged: true, warnings };
}

// ---------------------------------------------------------------------------
// DOCX: convert to HTML (keeps table structure), then to text with " | " cells.

export function htmlToText(html: string): string {
  const decode = (s: string) =>
    s
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  let s = html;
  s = s.replace(/<table[\s\S]*?<\/table>/gi, (table) => {
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) =>
      [...m[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
        .map((c) => (c[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
        .join(" | "),
    );
    return `\n\n${rows.join("\n")}\n\n`;
  });
  s = s.replace(/<(h[1-6])[^>]*>/gi, "\n\n").replace(/<\/(h[1-6])>/gi, "\n\n");
  s = s.replace(/<li[^>]*>/gi, "\n- ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n");
  s = decode(s.replace(/<[^>]+>/g, ""));
  return s.replace(/[ \t]+/g, " ").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function extractDocx(buf: Buffer): Promise<Extraction> {
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: buf })).value;
  } catch {
    throw new ExtractionError("This file could not be read as a Word document.");
  }
  return paginate(htmlToText(html));
}

async function extractPlain(buf: Buffer): Promise<Extraction> {
  const text = buf.toString("utf8").replace(/\r\n/g, "\n");
  if (text.includes("\u0000")) throw new ExtractionError("This file does not look like text.");
  return paginate(text);
}

/** Files without real pages are split into ~3,000-character sections so citations can still point somewhere. */
function paginate(text: string): Extraction {
  if (!text.trim()) throw new ExtractionError("This file is empty.");
  const paras = text.split(/\n{2,}/);
  const pages: Page[] = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length > 3000) {
      pages.push({ page: pages.length + 1, text: cur });
      cur = "";
    }
    cur += (cur ? "\n\n" : "") + p;
  }
  if (cur.trim()) pages.push({ page: pages.length + 1, text: cur });
  return { pages, paged: false, warnings: [] };
}

// ---------------------------------------------------------------------------

export function formatPages(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    let end = start;
    while (sorted[i + 1] === end + 1) end = sorted[++i]!;
    ranges.push(start === end ? `${start}` : `${start}-${end}`);
  }
  return ranges.length > 8 ? `${ranges.slice(0, 8).join(", ")}, ...` : ranges.join(", ");
}

export async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]!);
  });
  await Promise.all(workers);
}
