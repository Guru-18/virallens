import { createHash, randomUUID } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { requireUser, userId } from "../auth.js";
import { config } from "../config.js";
import { prisma, type Prisma, type Tx } from "../db.js";
import { HttpError, param, rateLimit } from "../http.js";
import { detectKind } from "../ingest/extract.js";
import { enqueue } from "../ingest/pipeline.js";

export const documentsRouter = Router();
documentsRouter.use(requireUser);

// Files are held in memory only, never written to disk.
const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: "utf8", // browsers send UTF-8 filenames
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

const MIME = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", text: "text/plain" };

const docSelect = {
  id: true,
  familyId: true,
  version: true,
  filename: true,
  mimeType: true,
  sizeBytes: true,
  status: true,
  error: true,
  warnings: true,
  pageCount: true,
  chunkCount: true,
  summary: true,
  createdAt: true,
  readyAt: true,
} satisfies Prisma.DocumentSelect;
type DocRow = Prisma.DocumentGetPayload<{ select: typeof docSelect }>;

/** One entry per document family: its live version, any version being processed, and history. */
documentsRouter.get("/", async (req, res) => {
  const rows = await prisma.document.findMany({
    where: { userId: userId(req) },
    select: docSelect,
    orderBy: { createdAt: "desc" },
  });
  const families = new Map<string, DocRow[]>();
  for (const r of rows) families.set(r.familyId, [...(families.get(r.familyId) ?? []), r]);
  const out = [...families.entries()].map(([familyId, versions]) => {
    versions.sort((a, b) => b.version - a.version);
    const current = versions.find((v) => v.status === "ready") ?? null;
    const latest = versions[0]!;
    return {
      familyId,
      filename: (current ?? latest).filename,
      current: current && view(current),
      // A newer upload that is still processing or failed, shown alongside the live version.
      pending: latest !== current && latest.status !== "superseded" ? view(latest) : null,
      versions: versions.map((v) => ({ id: v.id, version: v.version, filename: v.filename, status: v.status, createdAt: v.createdAt })),
      updatedAt: latest.createdAt,
    };
  });
  out.sort((a, b) => +b.updatedAt - +a.updatedAt);
  res.json({ documents: out });
});

function view(r: DocRow) {
  const { familyId: _familyId, mimeType, ...rest } = r;
  return { ...rest, paged: mimeType === "application/pdf" };
}

const uploadLimiter = rateLimit({ windowMs: 60 * 60_000, max: 60, key: (req) => `upload:${req.userId}` });

/**
 * Upload a file. Fields:
 *   replaces  - family id: upload as a new version of that document
 *   asNew     - "true": keep as a separate document even if one with the same name exists
 * Without either, a same-named document triggers 409 so the user decides: new version or separate.
 */
documentsRouter.post("/", uploadLimiter, upload.single("file"), async (req, res) => {
  const uid = userId(req);
  const file = req.file;
  if (!file) throw new HttpError(400, "Choose a file to upload.");
  const filename = file.originalname.slice(0, 255);
  const kind = detectKind(filename, file.mimetype);
  if (!kind) throw new HttpError(415, "Unsupported file type. Upload a PDF, Word (.docx), text, Markdown or CSV file.");
  if (!file.size) throw new HttpError(400, "This file is empty.");

  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const replaces = typeof req.body?.replaces === "string" ? req.body.replaces : null;
  const asNew = req.body?.asNew === "true";

  const doc = await prisma.$transaction(async (tx) => {
    // Serialize uploads per user so duplicate/same-name checks can't race.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${uid}))`;
    const live = { userId: uid, status: { in: ["ready", "processing"] } } satisfies Prisma.DocumentWhereInput;

    const dup = await tx.document.findFirst({ where: { ...live, sha256 }, select: { filename: true } });
    if (dup) throw new HttpError(409, `This exact file is already uploaded as "${dup.filename}".`, { code: "duplicate" });

    let familyId: string;
    let version = 1;
    if (replaces) {
      if (!/^[0-9a-f-]{36}$/i.test(replaces)) throw new HttpError(400, "Invalid document.");
      const fam = await tx.document.aggregate({ where: { familyId: replaces, userId: uid }, _max: { version: true } });
      if (fam._max.version == null) throw new HttpError(404, "The document you are replacing no longer exists.");
      familyId = replaces;
      version = fam._max.version + 1;
    } else {
      if (!asNew) {
        const same = await tx.document.findFirst({
          where: { ...live, filename: { equals: filename, mode: "insensitive" } },
          select: { familyId: true, filename: true },
        });
        if (same) {
          throw new HttpError(409, `You already have a document named "${same.filename}".`, {
            code: "same_name",
            familyId: same.familyId,
          });
        }
      }
      familyId = randomUUID();
    }

    const created = await tx.document.create({
      data: { userId: uid, familyId, version, filename, mimeType: MIME[kind], sizeBytes: file.size, sha256, status: "processing" },
      select: { id: true },
    });
    return { id: created.id, familyId, version };
  });

  enqueue({ documentId: doc.id, userId: uid, familyId: doc.familyId, filename, kind, buffer: file.buffer });
  res.status(202).json({ document: { ...doc, filename, status: "processing" } });
});

/**
 * Delete a document: every version, every chunk, and every chat answer that was
 * generated from it. "Deleted" means nothing derived from it remains.
 */
documentsRouter.delete("/:familyId", async (req, res) => {
  const uid = userId(req);
  const familyId = param(req, "familyId");
  const deleted = await prisma.$transaction(async (tx) => {
    // Chunks go with their document rows (ON DELETE CASCADE).
    const r = await tx.document.deleteMany({ where: { familyId, userId: uid } });
    if (!r.count) return 0;
    await redactAnswers(tx, uid, { familyId });
    return r.count;
  });
  if (!deleted) throw new HttpError(404, "Document not found.");
  res.json({ ok: true });
});

/** Replaces every answer that drew on the given document(s), then forgets the link. */
async function redactAnswers(tx: Tx, uid: string, match: { familyId: string } | { documentId: string }) {
  const sources = await tx.messageSource.findMany({
    where: { ...match, message: { conversation: { userId: uid } } },
    select: { messageId: true },
  });
  if (sources.length) {
    await tx.message.updateMany({
      where: { id: { in: sources.map((s) => s.messageId) } },
      data: { kind: "redacted", content: { text: "This answer was removed because a document it used was deleted." } },
    });
  }
  await tx.messageSource.deleteMany({ where: { ...match, message: { conversation: { userId: uid } } } });
}

/** Delete one older version from history (it has no chunks; this removes its record). */
documentsRouter.delete("/:familyId/versions/:id", async (req, res) => {
  const uid = userId(req);
  const id = param(req, "id");
  const familyId = param(req, "familyId");
  const deleted = await prisma.$transaction(async (tx) => {
    const r = await tx.document.deleteMany({
      where: { id, familyId, userId: uid, status: { in: ["superseded", "failed"] } },
    });
    if (!r.count) return 0;
    await redactAnswers(tx, uid, { documentId: id });
    return r.count;
  });
  if (!deleted) throw new HttpError(404, "Only older or failed versions can be removed individually.");
  res.json({ ok: true });
});
