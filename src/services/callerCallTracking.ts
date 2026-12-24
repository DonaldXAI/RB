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
  chartPeakForPricedCall,
  estimateMcBoundsFromChart,
  type ChartMcBounds,
} from "./chartCallMc.js";
import { fetchDexScreenerMarketCapUsd } from "./dexscreenerMc.js";
import { refreshAllCallerRanksDb, refreshCallerStatsDb } from "./callerAnalytics.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";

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
  /** fixed9 (sql v13). Absent when v13 has not been run — code then skips the spot columns. */
  spot_mc_source?: string | null;
  spot_mc_at?: string | null;
  spot_mc_pair_address?: string | null;
};

/**
 * Spot source written to caller_calls.spot_mc_source. "birdeye" is legacy (old rows, still readable);
 * "jupiter" needs sql/callers_no_birdeye_spot_sources_v14.sql (check constraint) — without it the row is
 * re-written with no spot (see SPOT_CONSTRAINT_FALLBACK below).
 */
type SpotSource = "dexscreener" | "jupiter";

/** Calls whose candle-based peak was refreshed recently (in-memory; a restart just refreshes once more). */
const lastPeakRefreshAt = new Map<string, number>();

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
  /** Dead pool: last printed MC can stay high after liquidity is gone (LUCI / TRANSLAN). */
  if (
    input.minutesSinceCall > 60 &&
    input.liquidityUsd !== null &&
    liq < MARKET_RULES.minLiquidityUsd
  ) {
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
 * No when it fails the fake-peak check vs entry (LUCI: entry ~11.6M, token-level MC ~269.5M),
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
    /**
     * Chart peak is the source of truth for this entry basis. Keeping a higher prior peak is only
     * safe when the entry did not change; otherwise a scaled stale peak survives the rewrite.
     */
    if (!input.entryUnchanged) return cap(Math.max(input.storedPeak, floor));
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
  /**
   * Dead-token dust current plus a 2×+ stored peak: re-read the chart. A peak refresh can scale an
   * old multiple onto a mismatched entry (max $223k × 7.56 → $1.7M) and then the row rugs, so the
   * normal peak refresh never runs again.
   */
  if (
    input.currentMc > 0 &&
    input.currentMc < Math.max(config.CALLER_SPOT_MC_MIN_USD, 3) &&
    input.entryMc > 0 &&
    input.peakMc >= input.entryMc * 2
  ) {
    return true;
  }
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
 * GeckoTerminal OHLCV backfill is requested only when the row still needs it AND the last attempt is older
 * than the cooldown (flat calls are ~45% of priced calls).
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

/**
 * fixed9: the chart open at the post time (GeckoTerminal price x on-chain supply) IS the call-time entry. When it disagrees with the stored
 * entry by more than CALLER_CHART_ENTRY_MISMATCH_RATIO, the stored entry was not a call-time price
 * (e.g. PUMPC: 22,734 = DexScreener's frozen pump.fun bonding-curve MC, while the token traded at
 * ~160k–240k when the calls were posted). Only for calls ≤ 14 days old (5m candles); older calls use
 * 1H/4H candles whose open is too coarse to overrule a stored entry.
 */
function chartEntryMismatch(storedEntry: number, chartEntry: number, ageDays: number): boolean {
  if (isPlaceholderEntryMc(storedEntry) || !(chartEntry > 0)) return false;
  if (ageDays > 14) return false;
  const hi = Math.max(storedEntry, chartEntry);
  const lo = Math.min(storedEntry, chartEntry);
  return hi / lo > config.CALLER_CHART_ENTRY_MISMATCH_RATIO;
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
  /** fixed9: limit the pass to these mints (targeted repair, e.g. PUMPC). */
  tokenCas?: string[];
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
  /** fixed9: rows whose stored entry was replaced by the chart call-time open (mismatch rule). */
  entryRebased: number;
  /** fixed9: unpriced rows with no verified spot market: current cleared to 0, stale pair removed. */
  spotCleared: number;
  /** no-birdeye: tracked rows whose peak was raised from GeckoTerminal candles this pass. */
  chartPeakRefreshed: number;
  /** no-birdeye: rows whose chart work was deferred to the next pass (time budget reached). */
  chartDeferred: number;
}> {
  const maxAgeDays = options?.maxAgeDays ?? 365;
  const repairPoolMc = options?.repairPoolMc === true;
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date();

  const tokenCaFilter = (options?.tokenCas ?? []).map((c) => c.trim()).filter(Boolean);
  /** select("*") so the v13 spot columns are picked up when present and nothing breaks when they are not. */
  let query = supabase
    .from("caller_calls")
    .select("*")
    .eq("is_demo", false)
    .gte("called_at", cutoff)
    .or(
      "moderation_status.eq.published,and(moderation_status.eq.rejected,reject_reason.eq.untracked_dead)",
    );
  if (tokenCaFilter.length) query = query.in("token_ca", tokenCaFilter);
  const rows = await query;
  if (rows.error) throwDb(rows.error, "load calls for price reconcile");

  const list = ((rows.data ?? []) as CallRow[]).slice().sort((a, b) => {
    /** Chart budget is finite: unpriced rows and current_mc=0 rows go first so they are not starved. */
    const rank = (r: CallRow) => {
      if (isPlaceholderEntryMc(Number(r.entry_mc))) return 0;
      if (!(Number(r.current_mc) > 0)) return 1;
      return 2;
    };
    return rank(a) - rank(b);
  });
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
      entryRebased: 0,
      spotCleared: 0,
      chartPeakRefreshed: 0,
      chartDeferred: 0,
    };
  }

  const uniqueCas = [...new Set(list.map((r) => r.token_ca.trim()).filter(isValidSolanaMint))];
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
  let entryRebased = 0;
  let spotCleared = 0;
  let chartPeakRefreshed = 0;
  let chartDeferred = 0;
  const minSpotMc = Math.max(config.CALLER_SPOT_MC_MIN_USD, 3);
  const chartBoundsCache = new Map<string, ChartMcBounds>();
  const passStartedAt = Date.now();
  const chartBudgetMs = config.CALLER_CHART_PASS_BUDGET_SECONDS * 1000;
  const chartBudgetLeft = () => repairPoolMc || Date.now() - passStartedAt < chartBudgetMs;
  const peakRefreshEveryMs = Math.max(5, config.CALLER_PRICE_REFRESH_MINUTES - 1) * 60_000;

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
    const wantsChart = shouldUseChartBackfill({
      repairPoolMc,
      entryMc,
      peakMc,
      currentMc: chartCurrentMc,
      calledAt,
      chartBackfillAttemptedAt: row.chart_backfill_attempted_at,
      now,
      ageDays,
    });
    /** Over the pass budget: defer (chart_backfill_attempted_at untouched, so it is retried next pass). */
    const useChart = wantsChart && chartBudgetLeft();
    if (wantsChart && !useChart) chartDeferred += 1;

    if (useChart) {
      const boundsKey = `${ca}:${Math.floor(calledAt.getTime() / 1000)}`;
      /** Cache every result in-pass, flat/empty included (cross-pass cache = chart_backfill_attempted_at). */
      let bounds: ChartMcBounds | undefined =
        repairPoolMc ? undefined : chartBoundsCache.get(boundsKey);
      if (!bounds) {
        bounds = await estimateMcBoundsFromChart({
          tokenCa: ca,
          calledAt,
          currentMc: chartCurrentMc,
        });
        chartBoundsCache.set(boundsKey, bounds);
      }
      if (bounds.attempted) chartAttemptedThisPass = true;
      const chartEntry = bounds.entryMc;
      /** Ignore placeholder-sized chart opens: a bad supply/pool read must not wipe a real stored entry. */
      if (chartEntry && chartEntry > 2 && !isPlaceholderEntryMc(chartEntry)) {
        const chartPeak = bounds.peakMc ?? 0;
        const chartPeakTrusted =
          chartPeak > chartEntry * 1.001 && !peakLooksFake(chartEntry, chartPeak);
        if (chartPeakTrusted) {
          if (!isPlaceholderEntryMc(entryMc) && chartEntryMismatch(entryMc, chartEntry, ageDays)) entryRebased += 1;
          entryMc = chartEntry;
          peakMc = clampPeakToCap(entryMc, chartPeak);
          chartReplacedPeak = true;
          chartPeaks += 1;
          chartWinSinceIso = bounds.winEligibleSinceIso;
        } else if (
          isPlaceholderEntryMc(entryMc) ||
          repairPoolMc ||
          chartEntryMismatch(entryMc, chartEntry, ageDays)
        ) {
          /**
           * First real call-time entry for a placeholder row, explicit admin repair, or (fixed9) a stored
           * entry that is not the call-time price (chart open differs by > CALLER_CHART_ENTRY_MISMATCH_RATIO).
           * Peak is reset to the chart entry: the old peak was measured against the wrong basis.
           */
          const keepPrior = repairPoolMc && chartEntry === priorEntryMc;
          if (!isPlaceholderEntryMc(entryMc) && chartEntry !== entryMc) entryRebased += 1;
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

    /**
     * no-birdeye: background peak refresh from GeckoTerminal 5m candles (incremental, in-memory cache) for
     * tracked calls: not placeholder, not untracked, not rugged, <= CALLER_PEAK_REFRESH_MAX_AGE_DAYS old,
     * at most once per CALLER_PRICE_REFRESH_MINUTES. Peak only ever goes UP here, as a multiple of the chart's
     * call-time open applied to the stored entry; same fake-peak guards; empty candles change nothing.
     */
    if (
      !useChart &&
      config.CALLER_PEAK_REFRESH_FROM_CHART &&
      !isPlaceholderEntryMc(entryMc) &&
      row.tracking_status !== "untracked" &&
      row.is_rug !== true &&
      ageDays <= config.CALLER_PEAK_REFRESH_MAX_AGE_DAYS &&
      now.getTime() - (lastPeakRefreshAt.get(row.id) ?? 0) >= peakRefreshEveryMs
    ) {
      if (!chartBudgetLeft()) {
        chartDeferred += 1;
      } else {
        const refreshed = await chartPeakForPricedCall({ tokenCa: ca, calledAt, storedEntryMc: entryMc });
        if (refreshed?.attempted) lastPeakRefreshAt.set(row.id, now.getTime());
        if (refreshed && refreshed.peakMc > peakMc && !peakLooksFake(entryMc, refreshed.peakMc)) {
          peakMc = clampPeakToCap(entryMc, refreshed.peakMc);
          chartPeakRefreshed += 1;
          if (!priorWinEligible && refreshed.winEligibleSinceIso) chartWinSinceIso = refreshed.winEligibleSinceIso;
        }
      }
    }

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
     * Untracked rescue (fixed9, no-birdeye sources): a SPOT (today) MC is stored for an unpriced call only
     * when it comes from a verified market for THIS mint — a DexScreener Solana pair where this mint is the
     * base token (any liquidity, as fixed9's Dex fallback), or a Jupiter price with liquidity >= $1k. The source, time and pair are
     * recorded (spot_mc_*), and the stored pair_address is overwritten, because legacy rows carried
     * pools of OTHER tokens (max/TRANSLAN → WONDER pool 46XS2F…, Pikku/BEAT → BEAT 3yEaii pool 12y22N…,
     * Vibed HNRQ/NOVA → HAMX pool H9kmtg…, Vibed 7E88 → another Vibed's pool 7QGTzq…).
     * No verified market → current_mc = 0 and no pair, so a stale old value ($0.77) or the seed
     * placeholder ($1) is never shown as a spot MC. Never stored as the call-time entry.
     */
    const unpricedForSpot = entryLooksUnpriced(entryMc);
    let spotSource: SpotSource | null = null;
    let spotPairAddress: string | null = null;
    if (unpricedForSpot) {
      const liveSpotOk =
        live !== undefined &&
        live.marketCapUsd >= minSpotMc &&
        (live.source === "dexscreener" ||
          (live.source === "jupiter" &&
            live.liquidityUsd !== null &&
            live.liquidityUsd >= MARKET_RULES.minLiquidityUsd));
      if (liveSpotOk && live && (live.source === "dexscreener" || live.source === "jupiter")) {
        currentMc = live.marketCapUsd;
        spotSource = live.source;
        spotPairAddress = live.pairAddress ?? null;
        if (live.source === "dexscreener") dexSpotOnly += 1;
      } else if (outcome?.status !== "transport_error") {
        /** The batch lookup already asked DexScreener + Jupiter: no verified market for this mint. */
        currentMc = 0;
        spotCleared += 1;
      } else {
        /** Batch lookup failed (transport): one direct DexScreener retry before clearing. */
        const dexMc = await fetchDexScreenerMarketCapUsd(ca);
        if (dexMc && dexMc.marketCapUsd >= minSpotMc) {
          currentMc = dexMc.marketCapUsd;
          spotSource = "dexscreener";
          spotPairAddress = dexMc.pairAddress;
          dexSpotOnly += 1;
        } else {
          currentMc = 0;
          spotCleared += 1;
        }
      }
    } else if (
      !live &&
      outcome?.status === "transport_error" &&
      row.tracking_status === "untracked" &&
      entryMc < MIN_TRACKED_ENTRY_MC_USD
    ) {
      /** no-birdeye: the batch already asked DexScreener; only retry it directly when that lookup failed. */
      /** Sub-minimum (not placeholder) untracked entry: keep fixed8 behaviour (Dex spot as current). */
      const dexMc = await fetchDexScreenerMarketCapUsd(ca);
      if (dexMc && dexMc.marketCapUsd >= minSpotMc) {
        currentMc = dexMc.marketCapUsd;
        dexSpotOnly += 1;
      }
    }

    if (!isPlaceholderEntryMc(entryMc) && !(currentMc > 0) && priorCurrentMc > 0) {
      /** Never persist current_mc = 0 on a priced call: keep the last positive current. */
      currentMc = priorCurrentMc;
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
      /** Set whenever GeckoTerminal OHLCV answered; never cleared here (drives the retry cooldown). */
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
    if (unpricedForSpot) {
      /** Overwrite (do not keep) a legacy pair: it may belong to another token. */
      patchBody.pair_address = spotPairAddress;
    } else if (live?.pairAddress) {
      patchBody.pair_address = live.pairAddress;
    }
    const hasSpotColumns = Object.prototype.hasOwnProperty.call(row, "spot_mc_source");
    if (hasSpotColumns) {
      patchBody.spot_mc_source = unpricedForSpot ? spotSource : null;
      patchBody.spot_mc_at = unpricedForSpot && spotSource ? now.toISOString() : null;
      patchBody.spot_mc_pair_address = unpricedForSpot ? spotPairAddress : null;
    }

    let patch = await supabase.from("caller_calls").update(patchBody).eq("id", row.id);
    if (patch.error && patch.error.code === "23514" && patchBody.spot_mc_source === "jupiter") {
      /**
       * SPOT_CONSTRAINT_FALLBACK: v14 not run yet (check constraint only allows dexscreener|birdeye).
       * Write the row without a spot MC rather than failing the whole update.
       */
      patchBody.spot_mc_source = null;
      patchBody.spot_mc_at = null;
      patchBody.spot_mc_pair_address = null;
      patchBody.current_mc = 0;
      patchBody.pair_address = null;
      patch = await supabase.from("caller_calls").update(patchBody).eq("id", row.id);
    }
    if (patch.error) {
      console.error("[callers] reconcile update failed", row.id, patch.error.message);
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

  return {
    updated,
    skippedNoMarket,
    errors,
    restored,
    chartPeaks,
    markedUntracked,
    fetchFailuresKept,
    dexSpotOnly,
    entryRebased,
    spotCleared,
    chartPeakRefreshed,
    chartDeferred,
  };
}

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const result = await reconcileCallerCallPrices({ maxAgeDays: 365 });
  return { updated: result.updated, errors: result.errors };
}