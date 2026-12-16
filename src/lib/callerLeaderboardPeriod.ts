import { HttpError } from "../config.js";
import { includeDemoRows, mapCallerRow } from "./callerPublicApi.js";
import { callerMeetsRankGate } from "./callerRankGates.js";
import { callCountsAsMeasured, entryLooksUnpriced } from "./callerUntracked.js";

export type LeaderboardPeriodId =
  | "30m"
  | "1h"
  | "4h"
  | "12h"
  | "24h"
  | "7d"
  | "30d"
  | "all";

export type LeaderboardPeriodMeta = {
  id: LeaderboardPeriodId;
  label: string;
  /** Browser/CDN hint; route may override Cache-Control per period */
  cacheSeconds: number;
};

export const DEFAULT_LEADERBOARD_PERIOD: LeaderboardPeriodId = "all";

export const LEADERBOARD_PERIODS: LeaderboardPeriodMeta[] = [
  { id: "all", label: "All", cacheSeconds: 45 },
  { id: "30m", label: "30m", cacheSeconds: 15 },
  { id: "1h", label: "1h", cacheSeconds: 20 },
  { id: "4h", label: "4h", cacheSeconds: 30 },
  { id: "12h", label: "12h", cacheSeconds: 35 },
  { id: "24h", label: "24h", cacheSeconds: 40 },
  { id: "7d", label: "7d", cacheSeconds: 45 },
  { id: "30d", label: "30d", cacheSeconds: 60 },
];

const PERIOD_MS: Record<Exclude<LeaderboardPeriodId, "all">, number> = {
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
  "12h": 12 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export function parseLeaderboardPeriod(raw: string | undefined): LeaderboardPeriodId {
  const normalized = (raw ?? DEFAULT_LEADERBOARD_PERIOD).trim().toLowerCase();
  const aliases: Record<string, LeaderboardPeriodId> = {
    "7d": "7d",
    "24h": "24h",
    "24hr": "24h",
    "1d": "24h",
  };
  const id = (aliases[normalized] ?? normalized) as LeaderboardPeriodId;
  if (LEADERBOARD_PERIODS.some((p) => p.id === id)) return id;
  throw new HttpError(400, `Invalid period. Use one of: ${LEADERBOARD_PERIODS.map((p) => p.id).join(", ")}`);
}

export function leaderboardPeriodMeta(id: LeaderboardPeriodId): LeaderboardPeriodMeta {
  return LEADERBOARD_PERIODS.find((p) => p.id === id)!;
}

export function leaderboardPeriodCutoffIso(id: LeaderboardPeriodId): string | null {
  if (id === "all") return null;
  return new Date(Date.now() - PERIOD_MS[id]).toISOString();
}

/** Matches public.compute_alpha_score (sql/callers_v1_hardening.sql + callers_alpha_score_v9.sql) */
export function computeCallerAlphaScore(input: {
  winRate: number;
  avgPeakMultiple: number;
  totalCalls: number;
  rugRate: number;
  highRiskRate: number;
}): number {
  const rugPenalty = Math.min(input.rugRate, 100) * 0.15;
  const highPenalty = Math.min(input.highRiskRate, 100) * 0.1;
  const score =
    input.winRate * 0.45 +
    Math.min(input.avgPeakMultiple, 10) * 4.0 +
    Math.min(input.totalCalls, 50) * 0.3 -
    rugPenalty -
    highPenalty;
  return Math.max(0, Math.min(100, score));
}

type CallerJoin = Record<string, unknown>;

type CallRow = {
  caller_id: string;
  entry_mc: number;
  peak_mc: number;
  is_win: boolean;
  is_rug: boolean;
  is_high_risk: boolean;
  quality_passed: boolean;
  tracking_status: string;
  callers: CallerJoin;
};

export function aggregateLeaderboardFromCalls(
  rows: CallRow[],
): ReturnType<typeof mapCallerRow>[] {
  const byCaller = new Map<
    string,
    {
      caller: CallerJoin;
      published: number;
      measured: number;
      wins: number;
      rugs: number;
      high: number;
      peakMultiples: number[];
    }
  >();

  for (const row of rows) {
    const caller = row.callers;
    if (!includeDemoRows() && caller.is_demo === true) continue;
    if (caller.is_hidden === true) continue;

    const entry = Number(row.entry_mc);
    const peak = Number(row.peak_mc);
    const measured = callCountsAsMeasured({
      entryMc: entry,
      qualityPassed: row.quality_passed === true,
      trackingStatus: String(row.tracking_status ?? ""),
    });

    let bucket = byCaller.get(row.caller_id);
    if (!bucket) {
      bucket = {
        caller,
        published: 0,
        measured: 0,
        wins: 0,
        rugs: 0,
        high: 0,
        peakMultiples: [],
      };
      byCaller.set(row.caller_id, bucket);
    }
    bucket.published += 1;
    /**
     * One definition (same as SQL refresh_caller_stats): rug and high-risk are counted over ALL
     * published calls and divided by published calls. Win rate / avg peak use measured calls only.
     * (Previously rugs/high were counted among measured calls but divided by published, so the board
     * disagreed with caller_stats / the profile — e.g. @axisalpha_ high-risk 1/6 vs 5/6.)
     */
    if (row.is_rug) bucket.rugs += 1;
    if (row.is_high_risk) bucket.high += 1;
    if (measured) {
      const peakMultiple = entry > 0 && !entryLooksUnpriced(entry) ? peak / entry : 0;
      bucket.measured += 1;
      if (row.is_win) bucket.wins += 1;
      if (peakMultiple > 0) bucket.peakMultiples.push(peakMultiple);
    }
  }

  const entries = [...byCaller.values()].map((b) => {
    const measured = b.measured;
    const winRate = measured > 0 ? (b.wins / measured) * 100 : 0;
    const rugRate = b.published > 0 ? (b.rugs / b.published) * 100 : 0;
    const highRiskRate = b.published > 0 ? (b.high / b.published) * 100 : 0;
    const avgPeak =
      b.peakMultiples.length > 0
        ? b.peakMultiples.reduce((sum, n) => sum + n, 0) / b.peakMultiples.length
        : 0;
    const alphaScore = computeCallerAlphaScore({
      winRate,
      avgPeakMultiple: avgPeak,
      totalCalls: measured,
      rugRate,
      highRiskRate,
    });
    const meetsRank = callerMeetsRankGate(measured);
    return {
      row: mapCallerRow(b.caller, {
        total_calls: b.published,
        quality_calls: measured,
        win_rate: winRate,
        avg_peak_multiple: avgPeak,
        rug_rate: rugRate,
        high_risk_rate: highRiskRate,
        alpha_score: alphaScore,
        rank: null,
      }),
      alphaScore,
      published: b.published,
      measured,
      meetsRank,
    };
  });

  const sorted = entries.sort((a, b) => {
    if (b.alphaScore !== a.alphaScore) return b.alphaScore - a.alphaScore;
    if (b.measured !== a.measured) return b.measured - a.measured;
    if (b.published !== a.published) return b.published - a.published;
    return a.row.handle.localeCompare(b.row.handle);
  });

  let rank = 0;
  return sorted.map((e) => {
    const statsRank = e.meetsRank ? ++rank : null;
    return {
      ...e.row,
      stats: e.row.stats
        ? {
            ...e.row.stats,
            rank: statsRank,
            qualifyingCalls: e.measured,
          }
        : null,
    };
  });
}