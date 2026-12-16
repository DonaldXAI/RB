import { config } from "../config.js";

/** Min qualifying (tracked + quality) calls required for a non-null leaderboard rank. */
export function minQualityCallsForRank(): number {
  return config.CALLER_MIN_QUALITY_CALLS_FOR_RANK;
}

export function callerMeetsRankGate(qualifyingCallCount: number): boolean {
  return qualifyingCallCount >= minQualityCallsForRank();
}