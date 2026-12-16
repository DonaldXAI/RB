import { config } from "../config.js";

/** Industry-style thresholds (XSCAN / calls.team–style caller boards). */
export const MARKET_RULES = {
  /** Win = peak MC reached at least this multiple of entry (not rugged). */
  hitPeakMultiple: 2,
  /** Measured call minimum entry MC (sub-$5k ignored for hit rate). */
  minEntryMcUsd: 5_000,
  /** Minimum liquidity to price a token (XSCAN uses ~$1k). */
  minLiquidityUsd: 1_000,
  /** Days we actively raise peak MC before locking row as completed. */
  trackingDays: 7,
  /** Rug when current MC ≤ this fraction of entry. */
  rugCurrentRatio: 0.3,
  /** Leaderboard / hit-rate stats after this many measured calls (calls.team uses 5). */
  minMeasuredCallsForRank: 5,
} as const;

export function callHit2x(entryMc: number, peakMc: number, isRug: boolean): boolean {
  if (isRug || !(entryMc > 0)) return false;
  return peakMc >= entryMc * config.CALLER_WIN_PEAK_MULTIPLE;
}

export function hitPeakMultipleConfig(): number {
  return config.CALLER_WIN_PEAK_MULTIPLE;
}

export function trackingCompleteAgeDays(): number {
  return config.CALLER_TRACKING_DAYS;
}