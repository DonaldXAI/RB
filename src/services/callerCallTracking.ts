import { config, supabase, throwDb } from "../config.js";
import { evaluateDexQuality, fetchDexScreenerTokensBatch } from "./dexscreener.js";
import { refreshAllCallerRanksDb, refreshCallerStatsDb } from "./callerAnalytics.js";

type CallRow = {
  id: string;
  caller_id: string;
  token_ca: string;
  token_symbol: string | null;
  token_name: string | null;
  entry_mc: number;
  peak_mc: number;
  current_mc: number;
  called_at: string;
  win_eligible_since: string | null;
  is_win: boolean;
  is_rug: boolean;
  is_high_risk: boolean;
  quality_passed: boolean;
  tracking_status: string;
  bond_tx_signature: string | null;
};

/** Seed SQL used tiny placeholder MC (e.g. $1). */
export function isPlaceholderEntryMc(entryMc: number): boolean {
  return entryMc > 0 && entryMc < 5_000;
}

export function evaluateCallerRug(input: {
  entryMc: number;
  currentMc: number;
  liquidityUsd: number | null;
  minutesSinceCall: number;
  hasDexData: boolean;
}): boolean {
  const entry = input.entryMc;
  if (!(entry > 0)) return false;
  const current = input.currentMc;
  if (current > 0 && current <= entry * 0.3) return true;
  const liq = input.liquidityUsd ?? 0;
  if (input.hasDexData && liq < 2_000 && input.minutesSinceCall > 60 && current < entry * 0.5) {
    return true;
  }
  if (!input.hasDexData && input.minutesSinceCall > 6 * 60 && current < entry * 0.3) {
    return true;
  }
  return false;
}

function recomputeWinState(input: {
  entryMc: number;
  peakMc: number;
  winEligibleSince: Date | null;
  isWin: boolean;
  isRug: boolean;
  now: Date;
}): { winEligibleSince: Date | null; isWin: boolean } {
  if (input.isRug) {
    return { winEligibleSince: null, isWin: false };
  }
  const sustainMs = config.CALLER_WIN_SUSTAIN_MINUTES * 60 * 1000;
  let winEligibleSince = input.winEligibleSince;
  if (input.entryMc > 0 && input.peakMc >= input.entryMc * 2) {
    if (!winEligibleSince) winEligibleSince = input.now;
  } else {
    winEligibleSince = null;
  }
  if (input.isWin && input.isRug) {
    return { winEligibleSince: null, isWin: false };
  }
  if (input.isWin) {
    return { winEligibleSince: input.winEligibleSince, isWin: true };
  }
  let isWin = false;
  if (winEligibleSince && input.now.getTime() - winEligibleSince.getTime() >= sustainMs) {
    isWin = true;
  }
  return { winEligibleSince, isWin };
}

function resetMcFromLive(liveMc: number): { entryMc: number; peakMc: number; currentMc: number } {
  return { entryMc: liveMc, peakMc: liveMc, currentMc: liveMc };
}

export async function reconcileCallerCallPrices(options?: {
  maxAgeDays?: number;
  /** Reset corrupted placeholder / cross-token MC rows from live Dex for this CA. */
  forceResetPlaceholderMc?: boolean;
}): Promise<{ updated: number; skippedNoDex: number; errors: number }> {
  const maxAgeDays = options?.maxAgeDays ?? 90;
  const forceReset = options?.forceResetPlaceholderMc !== false;
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date();

  const rows = await supabase
    .from("caller_calls")
    .select(
      "id, caller_id, token_ca, token_symbol, token_name, entry_mc, peak_mc, current_mc, called_at, win_eligible_since, is_win, is_rug, is_high_risk, quality_passed, tracking_status, bond_tx_signature",
    )
    .eq("moderation_status", "published")
    .eq("is_demo", false)
    .gte("called_at", cutoff);
  if (rows.error) throwDb(rows.error, "load calls for price reconcile");

  const list = (rows.data ?? []) as CallRow[];
  if (!list.length) return { updated: 0, skippedNoDex: 0, errors: 0 };

  const prices = await fetchDexScreenerTokensBatch(list.map((r) => r.token_ca.trim()));
  const touchedCallers = new Set<string>();
  let updated = 0;
  let skippedNoDex = 0;
  let errors = 0;

  for (const row of list) {
    const ca = row.token_ca.trim();
    const live = prices.get(ca);
    const calledAt = new Date(row.called_at);
    const minutesSince = (now.getTime() - calledAt.getTime()) / 60_000;
    const ageDays = minutesSince / (24 * 60);
    const launchSeed = typeof row.bond_tx_signature === "string" && row.bond_tx_signature.startsWith("launchseed");

    let entryMc = Number(row.entry_mc);
    let peakMc = Number(row.peak_mc);
    let currentMc = Number(row.current_mc);
    let isHighRisk = row.is_high_risk;
    let qualityPassed = row.quality_passed;
    let tokenSymbol = row.token_symbol;
    let tokenName = row.token_name;

    if (live && live.tokenCa === ca) {
      const placeholder = forceReset && (isPlaceholderEntryMc(entryMc) || (launchSeed && entryMc < peakMc * 0.01));
      if (placeholder) {
        const reset = resetMcFromLive(live.marketCapUsd);
        entryMc = reset.entryMc;
        peakMc = reset.peakMc;
        currentMc = reset.currentMc;
      } else {
        currentMc = live.marketCapUsd;
        peakMc = Math.max(peakMc, currentMc);
        if (entryMc <= 0) entryMc = currentMc;
      }
      const quality = evaluateDexQuality(live);
      isHighRisk = quality.isHighRisk;
      qualityPassed = quality.qualityPassed;
      if (live.symbol) tokenSymbol = live.symbol;
      if (live.name) tokenName = live.name;
    } else {
      skippedNoDex += 1;
    }

    const isRug = evaluateCallerRug({
      entryMc,
      currentMc,
      liquidityUsd: live?.liquidityUsd ?? null,
      minutesSinceCall: minutesSince,
      hasDexData: Boolean(live),
    });

    const win = recomputeWinState({
      entryMc,
      peakMc,
      winEligibleSince: row.win_eligible_since ? new Date(row.win_eligible_since) : null,
      isWin: row.is_win,
      isRug,
      now,
    });

    let finalWin = win.isWin;
    if (isRug) finalWin = false;

    const trackingStatus = ageDays >= 7 ? "completed" : "tracking";

    const patchBody: Record<string, unknown> = {
      entry_mc: entryMc,
      peak_mc: peakMc,
      current_mc: currentMc,
      win_eligible_since: isRug ? null : win.winEligibleSince?.toISOString() ?? null,
      is_win: finalWin,
      is_rug: isRug,
      is_high_risk: isHighRisk,
      quality_passed: qualityPassed,
      tracking_status: trackingStatus,
      token_symbol: tokenSymbol,
      token_name: tokenName,
    };
    if (live) {
      patchBody.entry_liquidity_usd = live.liquidityUsd;
      patchBody.pair_address = live.pairAddress;
    }

    const patch = await supabase.from("caller_calls").update(patchBody).eq("id", row.id);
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

  return { updated, skippedNoDex, errors };
}

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const result = await reconcileCallerCallPrices({ maxAgeDays: 90 });
  return { updated: result.updated, errors: result.errors + result.skippedNoDex };
}