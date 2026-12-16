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
  return mult > config.CALLER_MAX_PEAK_MULTIPLE;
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