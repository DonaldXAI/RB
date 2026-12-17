import type { Request } from "express";
import rateLimit, { type Options } from "express-rate-limit";

function clientKey(req: Request): string {
  const userId = req.user?.id;
  if (userId) return `user:${userId}`;
  return `ip:${req.ip ?? "unknown"}`;
}

function limiter(options: Partial<Options>) {
  return rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests" },
    ...options,
  });
}

export const bountiesSubmitLimiter = limiter({
  windowMs: 5 * 60 * 1000,
  limit: 4,
  keyGenerator: clientKey,
});

/** @deprecated Use bountiesSubmitLimiter */
export const raidsSubmitLimiter = bountiesSubmitLimiter;

export const payoutsRequestLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 5,
  keyGenerator: clientKey,
});

export const socialVerifyLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: clientKey,
});

/** Full X eligibility verify — backs $RHIVE daily cap (max 3/UTC day at top tier). */
export const eligibilityVerifyLimiter = limiter({
  windowMs: 24 * 60 * 60 * 1000,
  limit: 8,
  keyGenerator: clientKey,
});

export const adsActionLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 60,
  keyGenerator: (req) => req.ip ?? "unknown",
});

/** Homepage banner impressions — live slot only; tight per-IP cap. */
export const adsImpressionLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 12,
  keyGenerator: (req) => `ad-imp:${req.ip ?? "unknown"}`,
});

/** Outbound ad clicks via click-links / redirect helpers. */
export const adsClickLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 24,
  keyGenerator: (req) => `ad-clk:${req.ip ?? "unknown"}`,
});

export const adsBookLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 5,
  keyGenerator: clientKey,
});

/** Founder campaign creation (spam / DB abuse). */
export const campaignsLaunchLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: clientKey,
});

function adminKey(req: Request): string {
  const wallet = (req.get("x-admin-wallet") ?? "").trim();
  if (wallet) return `admin:${wallet}`;
  return `admin-ip:${req.ip ?? "unknown"}`;
}

/** Tighter cap on escrow-signed admin actions (SIWS headers). */
export const adminLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  keyGenerator: adminKey,
});

/** Early Adopters — X OAuth start (per signed-in user). */
export const eaOAuthStartLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  keyGenerator: clientKey,
});

/** Early Adopters — OAuth callback exchange (per IP; state binds user). */
export const eaOAuthCallbackLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  keyGenerator: (req) => `ea-oauth-cb:${req.ip ?? "unknown"}`,
});

/** Early Adopters — tester apply submissions. */
export const eaApplyLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  limit: 6,
  keyGenerator: clientKey,
});

/** Early Adopters — invite thread messages. */
export const eaMessageLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  keyGenerator: clientKey,
});

/** Early Adopters — subscription payment webhook. */
export const eaWebhookLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: (req) => `ea-wh:${req.ip ?? "unknown"}`,
});

export const telegramSupportWebhookLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: (req) => `tg-wh:${req.ip ?? "unknown"}`,
});

/** Cherry launch-token exchange (per IP; token itself is short-lived). */
export const cherryAuthLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => `cherry-auth:${req.ip ?? "unknown"}`,
});

export const callersIngestLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  limit: 12,
  keyGenerator: (req) => `callers-ingest:${req.ip ?? "unknown"}`,
});

export const callersReadLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 60,
  keyGenerator: (req) => `callers-read:${req.ip ?? "unknown"}`,
});