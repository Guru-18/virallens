import { Prisma, prisma, toVectorLiteral } from "../db.js";
import { summarizeDocument } from "../llm.js";
import { embed, VoyageRateLimitError } from "../voyage.js";
import { chunkPages } from "./chunk.js";
import { extract, ExtractionError } from "./extract.js";

export type IngestJob = {
  documentId: string;
  userId: string;
  familyId: string;
  filename: string;
  kind: "pdf" | "docx" | "text";
  buffer: Buffer;
};

// A small in-process queue: two documents are processed at a time, the rest wait.
// The file bytes exist only in memory for the life of the job and are never written to disk.
const queue: IngestJob[] = [];
let running = 0;
const CONCURRENCY = 2;

export function enqueue(job: IngestJob) {
  queue.push(job);
  pump();
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift()!;
    running++;
    ingest(job)
      .catch((err) => console.error("ingest crashed", job.documentId, err))
      .finally(() => {
        running--;
        pump();
      });
  }
}

async function ingest(job: IngestJob) {
  const { documentId, userId, familyId, filename } = job;
  try {
    const ex = await extract(job.buffer, job.kind);
    job.buffer = Buffer.alloc(0);
    const chunks = chunkPages(ex.pages);
    if (!chunks.length) throw new ExtractionError("No readable text was found in this file.");

    const label = (c: { pageStart: number; pageEnd: number }) =>
      `${ex.paged ? "Page" : "Section"} ${c.pageStart}${c.pageEnd !== c.pageStart ? `-${c.pageEnd}` : ""}`;
    // The filename and page go into the embedded text so a chunk's vector carries its context.
    const [vectors, summary] = await Promise.all([
      embed(chunks.map((c) => `Document: ${filename}\n${label(c)}\n\n${c.content}`), "document"),
      summarizeDocument(filename, ex.pages.map((p) => p.text).join("\n\n").slice(0, 60_000)).catch((err) => {
        console.warn("summary failed", documentId, err?.message);
        return null;
      }),
    ]);

    await prisma.$transaction(
      async (tx) => {
        // Lock the whole family so concurrent versions of the same document finish in order.
        const fam = await tx.$queryRaw<{ id: string; version: number; status: string }[]>`
          SELECT id, version, status::text AS status FROM documents
          WHERE family_id = ${familyId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
        const me = fam.find((r) => r.id === documentId);
        if (!me) return; // deleted while it was processing: store nothing

        // Raw SQL because Prisma can't write the vector column.
        for (let i = 0; i < chunks.length; i += 100) {
          const rows = chunks.slice(i, i + 100).map(
            (c, j) =>
              Prisma.sql`(${documentId}::uuid, ${userId}::uuid, ${c.ord}, ${c.pageStart}, ${c.pageEnd}, ${c.content}, ${toVectorLiteral(vectors[i + j]!)}::vector)`,
          );
          await tx.$executeRaw`
            INSERT INTO chunks (document_id, user_id, ord, page_start, page_end, content, embedding)
            VALUES ${Prisma.join(rows)}`;
        }

        const newerReady = fam.some((r) => r.status === "ready" && r.version > me.version);
        if (newerReady) {
          // A later version finished first; this one goes straight to history.
          await tx.chunk.deleteMany({ where: { documentId } });
          await tx.document.update({ where: { id: documentId }, data: { status: "superseded", readyAt: new Date() } });
          return;
        }

        // Swap versions in one transaction: the old version's chunks are deleted, not just hidden,
        // so no query can ever retrieve them, and there is no moment with zero or two live versions.
        const old = fam.filter((r) => r.id !== documentId && r.status === "ready").map((r) => r.id);
        if (old.length) {
          await tx.chunk.deleteMany({ where: { documentId: { in: old } } });
          await tx.document.updateMany({ where: { id: { in: old } }, data: { status: "superseded" } });
        }
        await tx.document.update({
          where: { id: documentId },
          data: {
            status: "ready",
            readyAt: new Date(),
            pageCount: ex.pages.length,
            chunkCount: chunks.length,
            warnings: ex.warnings,
            summary: summary ?? Prisma.DbNull,
          },
        });
      },
      // Large documents insert thousands of rows; Prisma's default 5s transaction timeout is too short.
      { timeout: 120_000, maxWait: 30_000 },
    );
  } catch (err) {
    const message =
      err instanceof ExtractionError
        ? err.message
        : err instanceof VoyageRateLimitError
          ? "The search indexing service is busy right now. Please upload the file again in a minute."
          : "Something went wrong while processing this file. Please try uploading it again.";
    if (!(err instanceof ExtractionError)) console.error("ingest failed", documentId, err);
    await prisma.chunk.deleteMany({ where: { documentId } });
    // updateMany: the document may have been deleted meanwhile, which is not an error.
    await prisma.document.updateMany({ where: { id: documentId }, data: { status: "failed", error: message } });
  }
}
