import type { NextFunction, Request, Response } from "express";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/**
 * Small fixed-window rate limiter keyed per user (or per IP before login).
 * In-memory is fine for a single instance; a multi-instance deploy would move it to Redis.
 */
export function rateLimit(opts: { windowMs: number; max: number; key: (req: Request) => string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    const k = opts.key(req);
    const entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      hits.set(k, { count: 1, resetAt: now + opts.windowMs });
      if (hits.size > 10_000) {
        for (const [key, e] of hits) if (e.resetAt <= now) hits.delete(key);
      }
      return next();
    }
    entry.count++;
    if (entry.count > opts.max) {
      return next(new HttpError(429, "Too many requests. Please slow down and try again shortly."));
    }
    next();
  };
}

export function param(req: Request, name: string): string {
  const v = req.params[name];
  if (typeof v !== "string" || !/^[0-9a-f-]{36}$/i.test(v)) throw new HttpError(404, "Not found");
  return v;
}
