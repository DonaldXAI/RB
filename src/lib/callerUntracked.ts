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
  if (!(entryMc >= MIN_TRACKED_ENTRY_MC_USD)) return false;
  const mult = peakMc / entryMc;
  return mult > config.CALLER_MAX_PEAK_MULTIPLE;
}