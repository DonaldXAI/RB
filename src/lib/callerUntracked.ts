import { config } from "../config.js";
import { isPlaceholderEntryMc } from "./callerMcMath.js";
import { MARKET_RULES } from "./callerMarketRules.js";

export const MIN_TRACKED_ENTRY_MC_USD = MARKET_RULES.minEntryMcUsd;

/** Symbols that must be re-priced from CA or marked untracked (seed / wrong-pool artifacts). */
export const FORCE_REPRICE_SYMBOLS = new Set([
  "LAURA",
  "BEAT",
  "LUCI",
  "NOVA",
  "SI-01",
  "クマ",
  "TWENIGHT",
  "VIBECOIN",
  "SOLCHY",
  "WONDER",
  "67",
  "LOOKSMAXING",
  "PUMPC",
  "TOMMY",
  "VIBESCHOOL",
  "2BEATS",
  "FINU",
  "SQUIRREL",
]);

export function isUntrackedTrackingStatus(status: string | null | undefined): boolean {
  return status === "untracked";
}

export function entryLooksUnpriced(entryMc: number): boolean {
  return entryMc <= 2 || isPlaceholderEntryMc(entryMc);
}

export function peakLooksFake(entryMc: number, peakMc: number): boolean {
  if (!(entryMc >= MIN_TRACKED_ENTRY_MC_USD)) return true;
  const mult = peakMc / entryMc;
  return mult > config.CALLER_MAX_PEAK_MULTIPLE;
}

export function countsAsQualifyingCall(input: {
  trackingStatus: string;
  qualityPassed: boolean;
  entryMc: number;
}): boolean {
  if (isUntrackedTrackingStatus(input.trackingStatus)) return false;
  if (entryLooksUnpriced(input.entryMc)) return false;
  if (!input.qualityPassed) return false;
  return true;
}