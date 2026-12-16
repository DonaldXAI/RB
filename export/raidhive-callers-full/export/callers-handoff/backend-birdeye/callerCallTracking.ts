import { config, supabase, throwDb } from "../config.js";
import { callHit2x, trackingCompleteAgeDays } from "../lib/callerMarketRules.js";
import {
  isPlaceholderEntryMc,
  mergeMcTracking,
} from "../lib/callerMcMath.js";
import { fetchCallerPriceOutcomes } from "./callerPriceTracker.js";
import {
  MIN_TRACKED_ENTRY_MC_USD,
  entryLooksUnpriced,
  peakLooksFake,
  peakInflatedByLiveOnly,
  trustPeakAndWinFromLiquidity,
} from "../lib/callerUntracked.js";
import {
  callNeedsChartPeakBackfill,
  estimateMcBoundsFromBirdeye,
  type BirdeyeMcBounds,
} from "./birdeyeCallMc.js";
import { fetchDexScreenerMarketCapUsd } from "./dexscreenerMc.js";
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
  pair_address: string | null;
  moderation_status: string;
  reject_reason: string | null;
  chart_backfill_attempted_at: string | null;
  entry_liquidity_usd: number | null;
};

export { isPlaceholderEntryMc } from "../lib/callerMcMath.js";

export function evaluateCallerRug(input: {
  entryMc: number;
  currentMc: number;
  liquidityUsd: number | null;
  minutesSinceCall: number;
  hasLiveMarket: boolean;
}): boolean {
  const entry = input.entryMc;
  if (!(entry > 0)) return false;
  const current = input.currentMc;
  if (!(current > 0)) return false;
  const liq = input.liquidityUsd ?? 0;
  if (current <= entry * 0.3) return true;
  if (input.hasLiveMarket && liq < 2_000 && input.minutesSinceCall > 60 && current < entry * 0.5) {
    return true;
  }
  return false;
}

function recomputeWinState(input: {
  entryMc: number;
  peakMc: number;
  winEligibleSince: Date | null;
  isRug: boolean;
  entryLiquidityUsd: number | null;
}): { winEligibleSince: Date | null; isWin: boolean } {
  if (input.isRug) {
    return { winEligibleSince: null, isWin: false };
  }
  const measured =
    input.entryMc >= MIN_TRACKED_ENTRY_MC_USD && !entryLooksUnpriced(input.entryMc);
  const trustedPeak = trustPeakAndWinFromLiquidity(input.entryLiquidityUsd);
  const isWin =
    measured &&
    trustedPeak &&
    callHit2x(input.entryMc, input.peakMc, false);
  return {
    winEligibleSince: isWin ? input.winEligibleSince : null,
    isWin,
  };
}

function qualityFromCallTimeLiquidity(
  entryLiquidityUsd: number | null,
  entryMc: number,
): { qualityPassed: boolean; isHighRisk: boolean } {
  const minLiqRank = config.CALLER_MIN_POOL_LIQUIDITY_USD;
  const minLiqIngest = config.CALLER_MIN_LIQUIDITY_USD;
  const entryOk =
    entryMc >= MIN_TRACKED_ENTRY_MC_USD && !entryLooksUnpriced(entryMc);
  const qualityPassed =
    entryLiquidityUsd !== null && entryLiquidityUsd >= minLiqRank && entryOk;
  const isHighRisk = entryLiquidityUsd === null || entryLiquidityUsd < minLiqIngest;
  return { qualityPassed, isHighRisk };
}

function sanitizeUntrustedPeak(input: {
  entryMc: number;
  storedPeak: number;
  currentMc: number;
  entryLiquidityUsd: number | null;
  chartReplacedPeak: boolean;
}): number {
  const floor = Math.max(
    input.entryMc,
    input.currentMc > 0 ? input.currentMc : input.entryMc,
  );
  const cap = (peak: number) => clampPeakToCap(input.entryMc, peak);

  if (input.chartReplacedPeak) {
    return cap(Math.max(input.storedPeak, input.entryMc));
  }

  if (peakLooksFake(input.entryMc, input.storedPeak)) {
    return cap(floor);
  }

  if (!trustPeakAndWinFromLiquidity(input.entryLiquidityUsd)) {
    // Low/missing call-time liquidity gates wins, not stored ATH from chart/live.
    return cap(Math.max(input.storedPeak, floor));
  }

  return cap(Math.max(floor, input.storedPeak));
}

function chartBackfillStillNeeded(input: {
  entryMc: number;
  peakMc: number;
  currentMc: number;
  calledAt: Date;
}): boolean {
  if (isPlaceholderEntryMc(input.entryMc)) return true;
  if (peakLooksFake(input.entryMc, input.peakMc)) return true;
  return callNeedsChartPeakBackfill(input);
}

function shouldUseChartBackfill(
  repairPoolMc: boolean,
  entryMc: number,
  peakMc: number,
  currentMc: number,
  calledAt: Date,
  chartBackfillAttemptedAt: string | null,
): boolean {
  if (repairPoolMc) return true;
  if (chartBackfillStillNeeded({ entryMc, peakMc, currentMc, calledAt })) return true;
  if (chartBackfillAttemptedAt) return false;
  return false;
}

function clampPeakToCap(entryMc: number, peakMc: number): number {
  if (!(entryMc > 0)) return peakMc;
  return Math.min(peakMc, entryMc * config.CALLER_MAX_PEAK_MULTIPLE);
}

function resolveTrackingStatus(input: {
  entryMc: number;
  priorStatus: string;
  ageDays: number;
}): "tracking" | "completed" | "untracked" {
  if (entryLooksUnpriced(input.entryMc)) return "untracked";
  if (input.ageDays >= trackingCompleteAgeDays()) return "completed";
  if (input.priorStatus === "completed") return "completed";
  return "tracking";
}

export async function reconcileCallerCallPrices(options?: {
  maxAgeDays?: number;
  repairPoolMc?: boolean;
}): Promise<{
  updated: number;
  skippedNoMarket: number;
  errors: number;
  restored: number;
  chartPeaks: number;
  markedUntracked: number;
  fetchFailuresKept: number;
}> {
  const maxAgeDays = options?.maxAgeDays ?? 365;
  const repairPoolMc = options?.repairPoolMc === true;
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date();

  const rows = await supabase
    .from("caller_calls")
    .select(
      "id, caller_id, token_ca, token_symbol, token_name, entry_mc, peak_mc, current_mc, called_at, win_eligible_since, is_win, is_rug, is_high_risk, quality_passed, tracking_status, bond_tx_signature, pair_address, moderation_status, reject_reason, chart_backfill_attempted_at, entry_liquidity_usd",
    )
    .eq("is_demo", false)
    .gte("called_at", cutoff)
    .or(
      "moderation_status.eq.published,and(moderation_status.eq.rejected,reject_reason.eq.untracked_dead)",
    );
  if (rows.error) throwDb(rows.error, "load calls for price reconcile");

  const list = (rows.data ?? []) as CallRow[];
  if (!list.length) {
    return {
      updated: 0,
      skippedNoMarket: 0,
      errors: 0,
      restored: 0,
      chartPeaks: 0,
      markedUntracked: 0,
      fetchFailuresKept: 0,
    };
  }

  const uniqueCas = [...new Set(list.map((r) => r.token_ca.trim()))];
  const outcomes = await fetchCallerPriceOutcomes(uniqueCas);
  const touchedCallers = new Set<string>();
  let updated = 0;
  let skippedNoMarket = 0;
  let errors = 0;
  let restored = 0;
  let chartPeaks = 0;
  let markedUntracked = 0;
  let fetchFailuresKept = 0;
  const chartBoundsCache = new Map<string, BirdeyeMcBounds>();

  for (const row of list) {
    const ca = row.token_ca.trim();
    const outcome = outcomes.get(ca);
    const calledAt = new Date(row.called_at);
    const minutesSince = (now.getTime() - calledAt.getTime()) / 60_000;
    const ageDays = minutesSince / (24 * 60);

    let entryMc = Number(row.entry_mc);
    let peakMc = Number(row.peak_mc);
    let currentMc = Number(row.current_mc);
    let isHighRisk = row.is_high_risk;
    let qualityPassed = row.quality_passed;
    let tokenSymbol = row.token_symbol;
    let tokenName = row.token_name;
    let moderationStatus = row.moderation_status === "rejected" ? "published" : row.moderation_status;
    if (moderationStatus === "published" && row.moderation_status === "rejected") {
      restored += 1;
    }

    let priorWinEligible = row.win_eligible_since ? new Date(row.win_eligible_since) : null;
    let chartWinSinceIso: string | null = null;
    let markChartBackfillAttempted = false;
    let chartReplacedPeak = false;
    let entryLiquidityUsd =
      row.entry_liquidity_usd !== null && row.entry_liquidity_usd !== undefined
        ? Number(row.entry_liquidity_usd)
        : null;

    const live = outcome?.status === "ok" ? outcome.snapshot : undefined;
    if (outcome?.status === "transport_error") {
      fetchFailuresKept += 1;
    }
    if (!live && outcome?.status !== "transport_error") {
      skippedNoMarket += 1;
    }

    if (live) {
      currentMc = live.marketCapUsd;
      if (entryLiquidityUsd === null && live.liquidityUsd !== null) {
        entryLiquidityUsd = live.liquidityUsd;
      }
      if (live.symbol && !(tokenSymbol?.trim())) tokenSymbol = live.symbol;
      if (live.name && !(tokenName?.trim())) tokenName = live.name;
    }

    const chartCurrentMc =
      currentMc > 0 ? currentMc : live?.marketCapUsd ?? 1;
    const useChart = shouldUseChartBackfill(
      repairPoolMc,
      entryMc,
      peakMc,
      chartCurrentMc,
      calledAt,
      row.chart_backfill_attempted_at,
    );

    if (useChart) {
      const boundsKey = `${ca}:${Math.floor(calledAt.getTime() / 1000)}`;
      let bounds: BirdeyeMcBounds | undefined =
        repairPoolMc ? undefined : chartBoundsCache.get(boundsKey);
      if (!bounds) {
        bounds = await estimateMcBoundsFromBirdeye({
          tokenCa: ca,
          calledAt,
          currentMc: chartCurrentMc,
        });
        if (
          bounds.entryMc &&
          bounds.entryMc > 0 &&
          bounds.peakMc &&
          bounds.peakMc > bounds.entryMc
        ) {
          chartBoundsCache.set(boundsKey, bounds);
        }
      }
      if (bounds.entryMc && bounds.entryMc > 0) {
        entryMc = bounds.entryMc;
        if (bounds.peakMc && bounds.peakMc > bounds.entryMc) {
          peakMc = clampPeakToCap(entryMc, bounds.peakMc);
          chartReplacedPeak = true;
          chartPeaks += 1;
        }
        chartWinSinceIso = bounds.winEligibleSinceIso;
      }
    } else if (live) {
      const merged = mergeMcTracking({
        storedEntry: entryMc,
        storedPeak: peakMc,
        liveCurrent: currentMc,
        calledAt,
        establishEntryFromLive: isPlaceholderEntryMc(entryMc),
      });
      entryMc = merged.entryMc;
      currentMc = merged.currentMc;
      const storedPeakBeforeLive = peakMc;
      peakMc = merged.peakMc;
      if (
        peakInflatedByLiveOnly({
          entryMc,
          storedPeak: storedPeakBeforeLive,
          liveCurrent: currentMc,
          chartReplacedPeak,
        }) ||
        peakLooksFake(entryMc, peakMc)
      ) {
        peakMc = clampPeakToCap(entryMc, Math.max(entryMc, storedPeakBeforeLive));
      }
    }

    const needsDexEntry =
      entryLooksUnpriced(entryMc) ||
      (row.tracking_status === "untracked" && entryMc < MIN_TRACKED_ENTRY_MC_USD);
    if (needsDexEntry) {
      const dexMc = await fetchDexScreenerMarketCapUsd(ca);
      if (dexMc && dexMc.marketCapUsd > 0) {
        entryMc = dexMc.marketCapUsd;
        currentMc = dexMc.marketCapUsd;
        peakMc = Math.max(peakMc, entryMc);
        if (entryLiquidityUsd === null && dexMc.liquidityUsd !== null) {
          entryLiquidityUsd = dexMc.liquidityUsd;
        }
      }
    }

    if (
      isPlaceholderEntryMc(Number(row.entry_mc)) &&
      !entryLooksUnpriced(entryMc) &&
      chartBackfillStillNeeded({ entryMc, peakMc, currentMc, calledAt })
    ) {
      const bounds = await estimateMcBoundsFromBirdeye({
        tokenCa: ca,
        calledAt,
        currentMc: currentMc > 0 ? currentMc : entryMc,
      });
      if (bounds.entryMc && bounds.entryMc > 0) {
        entryMc = bounds.entryMc;
      }
      if (bounds.peakMc && bounds.peakMc > entryMc) {
        peakMc = clampPeakToCap(entryMc, bounds.peakMc);
        chartReplacedPeak = true;
        chartPeaks += 1;
        chartWinSinceIso = bounds.winEligibleSinceIso;
      }
    }

    markChartBackfillAttempted =
      !chartBackfillStillNeeded({
        entryMc,
        peakMc,
        currentMc,
        calledAt,
      });

    peakMc = sanitizeUntrustedPeak({
      entryMc,
      storedPeak: peakMc,
      currentMc,
      entryLiquidityUsd,
      chartReplacedPeak,
    });

    const callTimeQuality = qualityFromCallTimeLiquidity(entryLiquidityUsd, entryMc);
    isHighRisk = callTimeQuality.isHighRisk;
    qualityPassed = callTimeQuality.qualityPassed;

    const trackingStatus = resolveTrackingStatus({
      entryMc,
      priorStatus: row.tracking_status,
      ageDays,
    });

    if (trackingStatus === "untracked") {
      markedUntracked += 1;
    }

    const untrackedRow = trackingStatus === "untracked";
    const isRug = untrackedRow
      ? false
      : evaluateCallerRug({
          entryMc,
          currentMc,
          liquidityUsd: live?.liquidityUsd ?? null,
          minutesSinceCall: minutesSince,
          hasLiveMarket: Boolean(live),
        });

    const winEligibleSinceInput =
      chartWinSinceIso ? new Date(chartWinSinceIso) : priorWinEligible;
    const win = recomputeWinState({
      entryMc,
      peakMc,
      winEligibleSince: winEligibleSinceInput,
      isRug,
      entryLiquidityUsd,
    });

    const patchBody: Record<string, unknown> = {
      entry_mc: entryMc,
      peak_mc: peakMc,
      current_mc: currentMc,
      chart_backfill_attempted_at: (() => {
        if (markChartBackfillAttempted) return now.toISOString();
        if (
          row.chart_backfill_attempted_at &&
          chartBackfillStillNeeded({ entryMc, peakMc, currentMc, calledAt })
        ) {
          return null;
        }
        return row.chart_backfill_attempted_at;
      })(),
      win_eligible_since: isRug || untrackedRow ? null : win.winEligibleSince?.toISOString() ?? null,
      is_win: untrackedRow ? false : win.isWin,
      is_rug: untrackedRow ? false : isRug,
      is_high_risk: isHighRisk,
      quality_passed: qualityPassed,
      tracking_status: trackingStatus,
      token_symbol: tokenSymbol,
      token_name: tokenName,
      moderation_status: live ? "published" : moderationStatus,
      reject_reason: live ? null : row.reject_reason,
    };
    if (entryLiquidityUsd !== null) {
      patchBody.entry_liquidity_usd = entryLiquidityUsd;
    }
    if (live?.pairAddress) patchBody.pair_address = live.pairAddress;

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

  return { updated, skippedNoMarket, errors, restored, chartPeaks, markedUntracked, fetchFailuresKept };
}

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const result = await reconcileCallerCallPrices({ maxAgeDays: 365 });
  return { updated: result.updated, errors: result.errors };
}