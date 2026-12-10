import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { errors as joseErrors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { config } from "./config.js";
import { Prisma, prisma } from "./db.js";
import { HttpError, rateLimit } from "./http.js";

const COOKIE = "vl_session";
const JWT_KEY = new TextEncoder().encode(config.JWT_SECRET);
const JWT_ISSUER = "virallens-api";
const JWT_AUDIENCE = "virallens-web";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

/**
 * Sessions are HS256 JWTs in an httpOnly cookie (never readable by page scripts).
 * Each token carries the user's sessionVersion ("ver"); signing out increments it,
 * which revokes every token issued before. Without that, a copied token would keep
 * working until it expired, even after sign-out or account deletion.
 */
async function startSession(res: Response, user: { id: string; sessionVersion: number }) {
  const token = await new SignJWT({ ver: user.sessionVersion })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(user.id)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${config.SESSION_DAYS}d`)
    .sign(JWT_KEY);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.COOKIE_SECURE,
    maxAge: config.SESSION_DAYS * 24 * 3600 * 1000,
    path: "/",
  });
}

/** Verifies the JWT; returns the user id, or null if the token is missing, invalid, expired or revoked. */
async function verifySession(token: unknown): Promise<string | null> {
  if (typeof token !== "string" || !token) return null;
  let sub: string | undefined;
  let ver: unknown;
  try {
    const { payload } = await jwtVerify(token, JWT_KEY, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    sub = payload.sub;
    ver = payload.ver;
  } catch (err) {
    if (err instanceof joseErrors.JOSEError) return null;
    throw err;
  }
  if (!sub || typeof ver !== "number") return null;
  // One primary-key lookup: the account must still exist and the token must not be revoked.
  const user = await prisma.user.findUnique({ where: { id: sub }, select: { sessionVersion: true } });
  if (!user || user.sessionVersion !== ver) return null;
  return sub;
}

/** Every route behind this middleware gets req.userId; all data access is scoped by it. */
export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const id = await verifySession(req.cookies?.[COOKIE]);
  if (!id) return next(new HttpError(401, "Your session has expired. Please sign in again."));
  req.userId = id;
  next();
}

export function userId(req: Request): string {
  if (!req.userId) throw new HttpError(401, "Please sign in.");
  return req.userId;
}

const credentials = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: "Enter a valid email address." })),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(200, "Password is too long."),
});

function parseCredentials(body: unknown) {
  const r = credentials.safeParse(body);
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? "Invalid input.");
  return r.data;
}

export const authRouter = Router();

// Slow down credential stuffing / signup spam per IP.
const authLimiter = rateLimit({ windowMs: 15 * 60_000, max: 30, key: (req) => `auth:${req.ip}` });

authRouter.post("/signup", authLimiter, async (req, res) => {
  const { email, password } = parseCredentials(req.body);
  const hash = await bcrypt.hash(password, 12);
  let user: { id: string; sessionVersion: number };
  try {
    user = await prisma.user.create({ data: { email, passwordHash: hash }, select: { id: true, sessionVersion: true } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError(409, "An account with that email already exists. Try signing in.");
    }
    throw err;
  }
  await startSession(res, user);
  res.status(201).json({ user: { id: user.id, email } });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const { email, password } = parseCredentials(req.body);
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, passwordHash: true, sessionVersion: true } });
  // Compare against a dummy hash when the user doesn't exist so timing doesn't reveal accounts.
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, "Incorrect email or password.");
  await startSession(res, user);
  res.json({ user: { id: user.id, email } });
});

/** Signs out everywhere: bumping sessionVersion revokes every token this user holds. */
authRouter.post("/logout", async (req, res) => {
  const id = await verifySession(req.cookies?.[COOKIE]);
  if (id) await prisma.user.update({ where: { id }, data: { sessionVersion: { increment: 1 } } });
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});

authRouter.get("/me", requireUser, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: userId(req) }, select: { id: true, email: true } });
  if (!user) throw new HttpError(401, "Please sign in.");
  res.json({ user });
});

/** Deletes the account and, through ON DELETE CASCADE, every document, chunk and conversation. */
authRouter.delete("/account", requireUser, async (req, res) => {
  await prisma.user.deleteMany({ where: { id: userId(req) } });
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});
