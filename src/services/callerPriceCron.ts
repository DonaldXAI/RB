import { config, supabase, throwDb } from "../config.js";
import { refreshAllCallerRanksDb, refreshCallerStatsDb } from "./callerAnalytics.js";
import { fetchDexScreenerTokensBatch } from "./dexscreener.js";

type TrackingRow = {
  id: string;
  caller_id: string;
  token_ca: string;
  entry_mc: number;
  peak_mc: number;
  current_mc: number;
  called_at: string;
  win_eligible_since: string | null;
  is_win: boolean;
};

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const sustainMs = config.CALLER_WIN_SUSTAIN_MINUTES * 60 * 1000;
  const now = new Date();

  const rows = await supabase
    .from("caller_calls")
    .select(
      "id, caller_id, token_ca, entry_mc, peak_mc, current_mc, called_at, win_eligible_since, is_win",
    )
    .eq("moderation_status", "published")
    .eq("tracking_status", "tracking")
    .gte("called_at", cutoff);
  if (rows.error) throwDb(rows.error, "load tracking caller calls");

  const list = (rows.data ?? []) as TrackingRow[];
  if (!list.length) return { updated: 0, errors: 0 };

  const prices = await fetchDexScreenerTokensBatch(list.map((r) => r.token_ca));
  const touchedCallers = new Set<string>();
  let updated = 0;
  let errors = 0;

  for (const row of list) {
    const live = prices.get(row.token_ca);
    if (!live) {
      errors += 1;
      continue;
    }
    const entryMc = Number(row.entry_mc);
    const peakMc = Math.max(Number(row.peak_mc), live.marketCapUsd);
    const currentMc = live.marketCapUsd;
    const calledAt = new Date(row.called_at);
    const minutesSince = (now.getTime() - calledAt.getTime()) / 60_000;
    const rugWindow = minutesSince <= 60;
    const isRug = rugWindow && currentMc <= entryMc * 0.15;

    let winEligibleSince = row.win_eligible_since ? new Date(row.win_eligible_since) : null;
    if (entryMc > 0 && peakMc >= entryMc * 2) {
      if (!winEligibleSince) winEligibleSince = now;
    } else {
      winEligibleSince = null;
    }

    let isWin = row.is_win;
    if (!isWin && winEligibleSince && now.getTime() - winEligibleSince.getTime() >= sustainMs) {
      isWin = true;
    }

    const ageDays = (now.getTime() - calledAt.getTime()) / (24 * 60 * 60 * 1000);
    const trackingStatus = ageDays >= 7 ? "completed" : "tracking";

    const patch = await supabase
      .from("caller_calls")
      .update({
        peak_mc: peakMc,
        current_mc: currentMc,
        win_eligible_since: winEligibleSince?.toISOString() ?? null,
        is_win: isWin,
        is_rug: isRug,
        tracking_status: trackingStatus,
      })
      .eq("id", row.id);
    if (patch.error) {
      errors += 1;
      continue;
    }
    updated += 1;
    touchedCallers.add(row.caller_id);
  }

  for (const callerId of touchedCallers) {
    await refreshCallerStatsDb(callerId);
  }
  if (touchedCallers.size) await refreshAllCallerRanksDb();

  return { updated, errors };
}