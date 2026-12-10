import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { authRouter } from "./auth.js";
import { config } from "./config.js";
import { prisma, recoverInterruptedJobs } from "./db.js";
import { HttpError } from "./http.js";
import { chatRouter } from "./routes/chat.js";
import { documentsRouter } from "./routes/documents.js";

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use(cors({ origin: config.FRONTEND_ORIGIN, credentials: true }));
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

// CSRF defence: state-changing requests must carry a custom header, which a browser only
// sends cross-origin after a CORS preflight that our CORS policy refuses for other origins.
app.use((req, _res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("X-Requested-With") !== "virallens") {
    return next(new HttpError(403, "Forbidden"));
  }
  next();
});

app.get("/api/health", async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true });
});
app.use("/api/auth", authRouter);
app.use("/api/documents", documentsRouter);
app.use("/api/conversations", chatRouter);

app.use((_req, _res, next) => next(new HttpError(404, "Not found")));
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return res.end();
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, ...err.details });
  }
  if (err instanceof multer.MulterError) {
    const msg = err.code === "LIMIT_FILE_SIZE" ? `Files must be under ${config.MAX_UPLOAD_MB} MB.` : "Upload failed.";
    return res.status(413).json({ error: msg });
  }
  if (err instanceof SyntaxError) return res.status(400).json({ error: "Invalid request body." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

await recoverInterruptedJobs();
app.listen(config.PORT, () => console.log(`API listening on :${config.PORT}`));
