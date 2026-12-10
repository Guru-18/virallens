import { config } from "./config.js";
import { Prisma, prisma, toVectorLiteral } from "./db.js";
import { embed, rerank } from "./voyage.js";

export type Passage = {
  chunkId: string;
  documentId: string;
  familyId: string;
  filename: string;
  version: number;
  paged: boolean;
  pageStart: number;
  pageEnd: number;
  content: string;
  score: number;
};

const RRF_K = 60;

/** How widely to search: candidates from each search, and passages kept after reranking. */
export type Depth = { candidates: number; final: number };
export const DEFAULT_DEPTH: Depth = { candidates: 40, final: 8 };

/**
 * Hybrid retrieval, always scoped to one user and to live document versions:
 *  1. vector search (meaning) and full-text search (exact terms: clause numbers, codes, names),
 *  2. merged with reciprocal rank fusion,
 *  3. reranked by a cross-encoder, dropping passages below a relevance floor.
 * Returning nothing is a valid outcome: the caller then says it could not find an answer.
 */
export async function retrieve(
  userId: string,
  query: string,
  familyIds?: string[],
  depth: Depth = DEFAULT_DEPTH,
): Promise<Passage[]> {
  const CANDIDATES = depth.candidates;
  const [qvec] = await embed([query], "query");
  const scope = familyIds?.length ? familyIds : null;

  const vector = toVectorLiteral(qvec!);
  // Scope: this user's live document versions, optionally narrowed to chosen documents.
  const live = Prisma.sql`c.user_id = ${userId}::uuid AND d.status = 'ready'
    AND (${scope}::uuid[] IS NULL OR d.family_id = ANY(${scope}::uuid[]))`;

  const rows = await prisma.$transaction(
    async (tx) => {
      // Filtered HNSW search can return too few rows when this user's chunks are a small share
      // of the index; iterative scanning keeps looking until the LIMIT is met.
      await tx.$executeRaw`SET LOCAL hnsw.ef_search = 200`;
      await tx.$executeRaw`SET LOCAL hnsw.iterative_scan = relaxed_order`;

      const vec = await tx.$queryRaw<{ id: string }[]>`
        SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id
        WHERE ${live} ORDER BY c.embedding <=> ${vector}::vector LIMIT ${CANDIDATES}`;
      // OR the query terms together (plainto_tsquery ANDs them, which almost never matches a question).
      const fts = await tx.$queryRaw<{ id: string }[]>`
        WITH q AS (
          SELECT to_tsquery('english', NULLIF(replace(plainto_tsquery('english', ${query})::text, '&', '|'), '')) AS q
        )
        SELECT c.id FROM chunks c JOIN documents d ON d.id = c.document_id, q
        WHERE ${live} AND q.q IS NOT NULL AND c.tsv @@ q.q
        ORDER BY ts_rank_cd(c.tsv, q.q) DESC LIMIT ${CANDIDATES}`;

      const fused = new Map<string, number>();
      const add = (ids: string[]) =>
        ids.forEach((id, rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));
      add(vec.map((r) => r.id));
      add(fts.map((r) => r.id));
      const top = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, CANDIDATES).map(([id]) => id);
      if (!top.length) return [];

      const found = await tx.chunk.findMany({
        where: { id: { in: top }, userId, document: { status: "ready" } },
        select: {
          id: true,
          pageStart: true,
          pageEnd: true,
          content: true,
          document: { select: { id: true, familyId: true, filename: true, version: true, mimeType: true } },
        },
      });
      const byId = new Map(found.map((r) => [r.id, r]));
      return top.map((id) => byId.get(id)).filter((r) => r !== undefined);
    },
    { timeout: 20_000 },
  );

  if (!rows.length) return [];
  const ranked = await rerank(
    query,
    rows.map((r) => `${r.document.filename}, page ${r.pageStart}\n${r.content}`),
    depth.final,
  );
  return ranked
    .filter((r) => r.score >= config.RERANK_MIN_SCORE)
    .map(({ index, score }) => {
      const r = rows[index]!;
      return {
        chunkId: r.id,
        documentId: r.document.id,
        familyId: r.document.familyId,
        filename: r.document.filename,
        version: r.document.version,
        paged: r.document.mimeType === "application/pdf",
        pageStart: r.pageStart,
        pageEnd: r.pageEnd,
        content: r.content,
        score,
      };
    });
}
