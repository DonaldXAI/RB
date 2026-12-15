import { supabase, throwDb } from "../config.js";
import { includeDemoRows, mapCallerRow } from "../lib/callerPublicApi.js";
import { callerMeetsRankGate } from "../lib/callerRankGates.js";
import {
  aggregateLeaderboardFromCalls,
  leaderboardPeriodCutoffIso,
  type LeaderboardPeriodId,
} from "../lib/callerLeaderboardPeriod.js";

export type LeaderboardFilters = {
  verifiedOnly: boolean;
  rhiveOnly: boolean;
  platform?: "x" | "telegram";
  q: string;
};

function applyLeaderboardFilters(
  entries: ReturnType<typeof mapCallerRow>[],
  filters: LeaderboardFilters,
): ReturnType<typeof mapCallerRow>[] {
  let out = entries;
  if (filters.verifiedOnly) out = out.filter((e) => e.identityVerified);
  if (filters.rhiveOnly) out = out.filter((e) => e.rhiveVerified);
  if (filters.platform === "x" || filters.platform === "telegram") {
    out = out.filter((e) => e.platform === filters.platform);
  }
  if (filters.q) {
    out = out.filter(
      (e) => e.handle.includes(filters.q) || e.displayName.toLowerCase().includes(filters.q),
    );
  }
  return out.slice(0, 100);
}

async function loadAllTimeLeaderboard(): Promise<ReturnType<typeof mapCallerRow>[]> {
  const row = await supabase
    .from("caller_stats")
    .select("*, callers!inner(*)")
    .order("rank", { ascending: true, nullsFirst: false })
    .limit(150);
  if (row.error) throwDb(row.error, "load caller leaderboard");

  return (row.data ?? [])
    .map((r) => {
      const caller = r.callers as Record<string, unknown>;
      if (!includeDemoRows() && caller.is_demo === true) return null;
      if (caller.is_hidden === true) return null;
      const stats = r as Record<string, unknown>;
      const qualityCalls = Number(stats.quality_calls ?? 0);
      if (!callerMeetsRankGate(qualityCalls)) return null;
      return mapCallerRow(caller, stats);
    })
    .filter(Boolean) as ReturnType<typeof mapCallerRow>[];
}

async function loadPeriodLeaderboard(period: LeaderboardPeriodId): Promise<ReturnType<typeof mapCallerRow>[]> {
  const cutoff = leaderboardPeriodCutoffIso(period);
  let query = supabase
    .from("caller_calls")
    .select(
      "caller_id, entry_mc, peak_mc, is_win, is_rug, is_high_risk, callers!inner(*)",
    )
    .eq("moderation_status", "published")
    .eq("quality_passed", true)
    .eq("is_demo", false);

  if (cutoff) query = query.gte("called_at", cutoff);

  const row = await query.limit(5000);
  if (row.error) throwDb(row.error, "load caller calls for period leaderboard");

  return aggregateLeaderboardFromCalls((row.data ?? []) as unknown as Parameters<typeof aggregateLeaderboardFromCalls>[0]);
}

export async function loadCallerLeaderboardEntries(
  period: LeaderboardPeriodId,
  filters: LeaderboardFilters,
): Promise<ReturnType<typeof mapCallerRow>[]> {
  const raw = period === "all" ? await loadAllTimeLeaderboard() : await loadPeriodLeaderboard(period);
  return applyLeaderboardFilters(raw, filters);
}