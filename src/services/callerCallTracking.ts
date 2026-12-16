import { config, supabase, throwDb } from "../config.js";
import { MARKET_RULES, callHit2x, trackingCompleteAgeDays } from "../lib/callerMarketRules.js";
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

/**
 * Can this current MC be used as a peak floor / to raise peak?
 * No when it fails the fake-peak check vs entry (LUCI: entry ~11.6M, Birdeye token MC ~269.5M),
 * or when it comes from a live snapshot with no real pool behind it (liquidity missing / under the
 * market-rules minimum) — token-level MC with no pool is not a tradable price.
 */
function currentMcTrustedForPeak(input: {
  entryMc: number;
  currentMc: number;
  liveLiquidityUsd: number | null;
  fromLiveSnapshot: boolean;
}): boolean {
  if (!(input.currentMc > 0)) return false;
  if (peakLooksFake(input.entryMc, input.currentMc)) return false;
  if (input.fromLiveSnapshot) {
    const liq = input.liveLiquidityUsd;
    if (liq === null || !(liq >= MARKET_RULES.minLiquidityUsd)) return false;
  }
  return true;
}

function sanitizeUntrustedPeak(input: {
  entryMc: number;
  storedPeak: number;
  /** Prior DB peak (before this pass), used as fallback when a new peak candidate is fake. */
  priorPeak: number;
  /** Entry is unchanged from the DB row, so priorPeak is on the same basis. */
  entryUnchanged: boolean;
  /** Current MC only when currentMcTrustedForPeak, else 0. */
  trustedCurrentMc: number;
  chartReplacedPeak: boolean;
}): number {
  const entry = input.entryMc;
  const floor = Math.max(entry, input.trustedCurrentMc > 0 ? input.trustedCurrentMc : entry);
  const cap = (peak: number) => clampPeakToCap(entry, peak);
  const priorTrusted =
    input.entryUnchanged && input.priorPeak > 0 && !peakLooksFake(entry, input.priorPeak)
      ? input.priorPeak
      : 0;

  /** Chart-derived peaks get the same fake-peak check as everything else (LUCI / クマ). */
  if (peakLooksFake(entry, input.storedPeak)) {
    return cap(Math.max(floor, priorTrusted));
  }

  if (input.chartReplacedPeak) {
    /** Never wipe a real stored peak: keep the higher of chart peak and trusted prior peak. */
    return cap(Math.max(input.storedPeak, priorTrusted, floor));
  }

  // Low/missing call-time liquidity gates wins (recomputeWinState), not the stored ATH.
  return cap(Math.max(input.storedPeak, floor));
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

function chartRetryCooldownMs(ageDays: number): number {
  const base = config.CALLER_CHART_RETRY_COOLDOWN_MINUTES * 60_000;
  /** Completed (past tracking window) calls rarely change: back off 4×. */
  return ageDays >= trackingCompleteAgeDays() ? base * 4 : base;
}

function chartAttemptCoolingDown(attemptedAt: string | null, now: Date, ageDays: number): boolean {
  if (!attemptedAt) return false;
  const t = Date.parse(attemptedAt);
  if (!Number.isFinite(t)) return false;
  return now.getTime() - t < chartRetryCooldownMs(ageDays);
}

/**
 * Birdeye OHLCV is requested only when the row still needs it AND the last attempt is older than the
 * cooldown (flat calls are ~45% of priced calls; previously they hit Birdeye on every pass).
 * repairPoolMc (admin repair) always re-charts.
 */
function shouldUseChartBackfill(input: {
  repairPoolMc: boolean;
  entryMc: number;
  peakMc: number;
  currentMc: number;
  calledAt: Date;
  chartBackfillAttemptedAt: string | null;
  now: Date;
  ageDays: number;
}): boolean {
  if (input.repairPoolMc) return true;
  if (!chartBackfillStillNeeded(input)) return false;
  return !chartAttemptCoolingDown(input.chartBackfillAttemptedAt, input.now, input.ageDays);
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
  /** Untracked rows where DexScreener spot MC was shown as current (entry left untouched). */
  dexSpotOnly: number;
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
      dexSpotOnly: 0,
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
  let dexSpotOnly = 0;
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
    let chartAttemptedThisPass = false;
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

    const priorEntryMc = entryMc;
    const priorPeakMc = peakMc;
    const priorCurrentMc = currentMc;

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
    const useChart = shouldUseChartBackfill({
      repairPoolMc,
      entryMc,
      peakMc,
      currentMc: chartCurrentMc,
      calledAt,
      chartBackfillAttemptedAt: row.chart_backfill_attempted_at,
      now,
      ageDays,
    });

    if (useChart) {
      const boundsKey = `${ca}:${Math.floor(calledAt.getTime() / 1000)}`;
      /** Cache every result in-pass, flat/empty included (cross-pass cache = chart_backfill_attempted_at). */
      let bounds: BirdeyeMcBounds | undefined =
        repairPoolMc ? undefined : chartBoundsCache.get(boundsKey);
      if (!bounds) {
        bounds = await estimateMcBoundsFromBirdeye({
          tokenCa: ca,
          calledAt,
          currentMc: chartCurrentMc,
        });
        chartBoundsCache.set(boundsKey, bounds);
      }
      if (bounds.attempted) chartAttemptedThisPass = true;
      const chartEntry = bounds.entryMc;
      if (chartEntry && chartEntry > 0) {
        const chartPeak = bounds.peakMc ?? 0;
        const chartPeakTrusted =
          chartPeak > chartEntry * 1.001 && !peakLooksFake(chartEntry, chartPeak);
        if (chartPeakTrusted) {
          entryMc = chartEntry;
          peakMc = clampPeakToCap(entryMc, chartPeak);
          chartReplacedPeak = true;
          chartPeaks += 1;
          chartWinSinceIso = bounds.winEligibleSinceIso;
        } else if (isPlaceholderEntryMc(entryMc) || repairPoolMc) {
          /** First real call-time entry for a placeholder row (or explicit admin repair). */
          const keepPrior = repairPoolMc && chartEntry === priorEntryMc;
          entryMc = chartEntry;
          peakMc = keepPrior ? Math.max(chartEntry, priorPeakMc) : chartEntry;
          chartWinSinceIso = bounds.winEligibleSinceIso;
        }
        /** Flat/untrusted chart on a row with a real entry: keep stored entry + peak (no churn). */
      }
    }

    /**
     * Current MC trust is judged against the FINAL entry. A fake current (LUCI 269.5M on a 11.6M entry)
     * is never stored or used as a peak floor; fall back to the prior stored current if that is sane,
     * otherwise show entry until a trusted price exists.
     */
    if (currentMc > 0 && !isPlaceholderEntryMc(entryMc) && peakLooksFake(entryMc, currentMc)) {
      currentMc =
        priorCurrentMc > 0 && !peakLooksFake(entryMc, priorCurrentMc)
          ? priorCurrentMc
          : entryMc;
    }
    const trustedCurrentMc = currentMcTrustedForPeak({
      entryMc,
      currentMc,
      liveLiquidityUsd: live?.liquidityUsd ?? null,
      fromLiveSnapshot: Boolean(live),
    })
      ? currentMc
      : 0;

    if (!useChart && live && !isPlaceholderEntryMc(entryMc)) {
      /** Never establish a call-time entry from today's live MC (establishEntryFromLive=false). */
      const merged = mergeMcTracking({
        storedEntry: entryMc,
        storedPeak: peakMc,
        liveCurrent: trustedCurrentMc,
        calledAt,
        establishEntryFromLive: false,
      });
      const storedPeakBeforeLive = peakMc;
      peakMc = merged.peakMc;
      if (
        peakInflatedByLiveOnly({
          entryMc,
          storedPeak: storedPeakBeforeLive,
          liveCurrent: trustedCurrentMc,
          chartReplacedPeak,
        }) ||
        peakLooksFake(entryMc, peakMc)
      ) {
        peakMc = clampPeakToCap(entryMc, Math.max(entryMc, storedPeakBeforeLive));
      }
    }

    /**
     * Untracked rescue: DexScreener is SPOT only. Show today's MC as current_mc and save the pair,
     * but never store it as the call-time entry — the row stays untracked (excluded from stats)
     * until Birdeye OHLCV supplies a real call-time entry.
     */
    const needsDexSpot =
      !live &&
      (entryLooksUnpriced(entryMc) ||
        (row.tracking_status === "untracked" && entryMc < MIN_TRACKED_ENTRY_MC_USD));
    let dexPairAddress: string | null = null;
    if (needsDexSpot) {
      const dexMc = await fetchDexScreenerMarketCapUsd(ca);
      if (dexMc && dexMc.marketCapUsd > 0) {
        currentMc = dexMc.marketCapUsd;
        dexPairAddress = dexMc.pairAddress;
        dexSpotOnly += 1;
      }
    }

    if (isPlaceholderEntryMc(entryMc)) {
      /** Placeholder entry: peak is meaningless, keep it equal to the placeholder. */
      peakMc = entryMc;
    } else {
      peakMc = sanitizeUntrustedPeak({
        entryMc,
        storedPeak: peakMc,
        priorPeak: priorPeakMc,
        entryUnchanged: entryMc === priorEntryMc,
        trustedCurrentMc,
        chartReplacedPeak,
      });
    }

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
      /** Set whenever Birdeye OHLCV was requested; never cleared here (drives the retry cooldown). */
      chart_backfill_attempted_at: chartAttemptedThisPass
        ? now.toISOString()
        : row.chart_backfill_attempted_at,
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
    else if (dexPairAddress && !row.pair_address) patchBody.pair_address = dexPairAddress;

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

  return { updated, skippedNoMarket, errors, restored, chartPeaks, markedUntracked, fetchFailuresKept, dexSpotOnly };
}

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const result = await reconcileCallerCallPrices({ maxAgeDays: 365 });
  return { updated: result.updated, errors: result.errors };
}