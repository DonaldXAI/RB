import type { NextFunction, Request, Response } from "express";

/** CDN/browser cache for anonymous GET JSON (short TTL). */
export function publicCacheSeconds(maxAge: number, staleWhileRevalidate = maxAge * 2) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("Cache-Control", `public, max-age=${maxAge}, stale-while-revalidate=${staleWhileRevalidate}`);
    next();
  };
}