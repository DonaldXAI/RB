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
    .order("alpha_score", { ascending: false, nullsFirst: false })
    .limit(150);
  if (row.error) throwDb(row.error, "load caller leaderboard");

  const entries = (row.data ?? [])
    .map((r) => {
      const caller = r.callers as Record<string, unknown>;
      if (!includeDemoRows() && caller.is_demo === true) return null;
      if (caller.is_hidden === true) return null;
      const stats = r as Record<string, unknown>;
      const qualityCalls = Number(stats.quality_calls ?? 0);
      if (!callerMeetsRankGate(qualityCalls)) return null;
      const mapped = mapCallerRow(caller, stats);
      const rank = stats.rank as number | null;
      return {
        ...mapped,
        stats: mapped.stats
          ? {
              ...mapped.stats,
              rank: typeof rank === "number" ? rank : null,
            }
          : null,
      };
    })
    .filter(Boolean) as ReturnType<typeof mapCallerRow>[];

  if (entries.length) return entries;

  const periodEntries = await loadPeriodLeaderboard("30d");
  if (periodEntries.length) return periodEntries;

  // No measured calls yet (e.g. Birdeye not priced) — still list launch callers by volume.
  return loadUnrankedCallerRoster();
}

async function loadUnrankedCallerRoster(): Promise<ReturnType<typeof mapCallerRow>[]> {
  const row = await supabase
    .from("caller_stats")
    .select("*, callers!inner(*)")
    .gt("total_calls", 0)
    .order("total_calls", { ascending: false })
    .limit(100);
  if (row.error) throwDb(row.error, "load unranked caller roster");

  return (row.data ?? [])
    .map((r) => {
      const caller = r.callers as Record<string, unknown>;
      if (!includeDemoRows() && caller.is_demo === true) return null;
      if (caller.is_hidden === true) return null;
      return mapCallerRow(caller, r as Record<string, unknown>);
    })
    .filter(Boolean) as ReturnType<typeof mapCallerRow>[];
}

async function loadUnrankedCallerRosterInPeriod(
  period: LeaderboardPeriodId,
): Promise<ReturnType<typeof mapCallerRow>[]> {
  const cutoff = leaderboardPeriodCutoffIso(period);
  let callQuery = supabase
    .from("caller_calls")
    .select("caller_id")
    .eq("moderation_status", "published")
    .eq("is_demo", false);
  if (cutoff) callQuery = callQuery.gte("called_at", cutoff);
  const calls = await callQuery.limit(5000);
  if (calls.error) throwDb(calls.error, "load period caller ids");
  const ids = [...new Set((calls.data ?? []).map((r) => r.caller_id as string))];
  if (!ids.length) return [];

  const row = await supabase
    .from("caller_stats")
    .select("*, callers!inner(*)")
    .in("caller_id", ids)
    .order("total_calls", { ascending: false })
    .limit(100);
  if (row.error) throwDb(row.error, "load period unranked caller roster");

  return (row.data ?? [])
    .map((r) => {
      const caller = r.callers as Record<string, unknown>;
      if (!includeDemoRows() && caller.is_demo === true) return null;
      if (caller.is_hidden === true) return null;
      return mapCallerRow(caller, r as Record<string, unknown>);
    })
    .filter(Boolean) as ReturnType<typeof mapCallerRow>[];
}

async function loadPeriodLeaderboard(period: LeaderboardPeriodId): Promise<ReturnType<typeof mapCallerRow>[]> {
  const cutoff = leaderboardPeriodCutoffIso(period);
  let query = supabase
    .from("caller_calls")
    .select(
      "caller_id, entry_mc, peak_mc, is_win, is_rug, is_high_risk, quality_passed, tracking_status, callers!inner(*)",
    )
    .eq("moderation_status", "published")
    .eq("is_demo", false);

  if (cutoff) query = query.gte("called_at", cutoff);

  const row = await query.limit(5000);
  if (row.error) throwDb(row.error, "load caller calls for period leaderboard");

  const aggregated = aggregateLeaderboardFromCalls(
    (row.data ?? []) as unknown as Parameters<typeof aggregateLeaderboardFromCalls>[0],
  );
  if (aggregated.length) return aggregated;

  return loadUnrankedCallerRosterInPeriod(period);
}

export async function loadCallerLeaderboardEntries(
  period: LeaderboardPeriodId,
  filters: LeaderboardFilters,
): Promise<ReturnType<typeof mapCallerRow>[]> {
  const raw = period === "all" ? await loadAllTimeLeaderboard() : await loadPeriodLeaderboard(period);
  return applyLeaderboardFilters(raw, filters);
}