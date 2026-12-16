import { config } from "../config.js";
import { isPlaceholderEntryMc } from "./callerMcMath.js";
import { MARKET_RULES } from "./callerMarketRules.js";

export const MIN_TRACKED_ENTRY_MC_USD = MARKET_RULES.minEntryMcUsd;

export function isUntrackedTrackingStatus(status: string | null | undefined): boolean {
  return status === "untracked";
}

export function entryLooksUnpriced(entryMc: number): boolean {
  return isPlaceholderEntryMc(entryMc);
}

export function countsForLeaderboardStats(entryMc: number, qualityPassed: boolean): boolean {
  return qualityPassed && entryMc >= MIN_TRACKED_ENTRY_MC_USD && !entryLooksUnpriced(entryMc);
}

export function peakLooksFake(entryMc: number, peakMc: number): boolean {
  if (!(entryMc > 0) || !(peakMc > 0)) return false;
  const mult = peakMc / entryMc;
  if (mult > config.CALLER_MAX_PEAK_MULTIPLE) return true;
  /** OHLCV wicks on micro-cap entries (e.g. 121× on ~$1.5k entry) */
  if (entryMc < 10_000 && mult > 50) return true;
  if (entryMc < 3_000 && mult > 35) return true;
  return false;
}

/** Peak / win from OHLCV are not trusted when the pool had ~no liquidity at call time. */
export function trustPeakAndWinFromLiquidity(entryLiquidityUsd: number | null | undefined): boolean {
  if (entryLiquidityUsd === null || entryLiquidityUsd === undefined) return false;
  return entryLiquidityUsd >= config.CALLER_MIN_POOL_LIQUIDITY_USD;
}

export function callCountsAsMeasured(input: {
  entryMc: number;
  qualityPassed: boolean;
  trackingStatus: string;
}): boolean {
  if (input.trackingStatus === "untracked") return false;
  return countsForLeaderboardStats(input.entryMc, input.qualityPassed);
}