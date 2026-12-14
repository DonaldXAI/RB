import { config } from "../config.js";
import { utcDateKey } from "./eligibilityPolicy.js";

export function readEligibilityAiDailyCount(notes: Record<string, unknown> | null | undefined, nowMs = Date.now()): number {
  const block = notes?.eligibilityAiDaily;
  if (!block || typeof block !== "object") return 0;
  const row = block as { date?: unknown; count?: unknown };
  if (row.date !== utcDateKey(nowMs)) return 0;
  const count = Number(row.count ?? 0);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

export function bumpEligibilityAiDailyCount(
  notes: Record<string, unknown>,
  nowMs = Date.now(),
): Record<string, unknown> {
  const date = utcDateKey(nowMs);
  const used = readEligibilityAiDailyCount(notes, nowMs);
  return {
    ...notes,
    eligibilityAiDaily: { date, count: used + 1 },
  };
}

export function canRunEligibilityAiReview(notes: Record<string, unknown> | null | undefined, nowMs = Date.now()): boolean {
  return readEligibilityAiDailyCount(notes, nowMs) < config.ELIGIBILITY_AI_REVIEWS_MAX_PER_UTC_DAY;
}

export function eligibilityAiReviewsRemaining(notes: Record<string, unknown> | null | undefined, nowMs = Date.now()): number {
  return Math.max(0, config.ELIGIBILITY_AI_REVIEWS_MAX_PER_UTC_DAY - readEligibilityAiDailyCount(notes, nowMs));
}