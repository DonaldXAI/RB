import { config } from "../config.js";

/** Min quality_passed published calls required for a non-null leaderboard rank. */
export function minQualityCallsForRank(): number {
  return config.CALLER_MIN_QUALITY_CALLS_FOR_RANK;
}

export function callerMeetsRankGate(qualityPassedCallCount: number): boolean {
  return qualityPassedCallCount >= minQualityCallsForRank();
}