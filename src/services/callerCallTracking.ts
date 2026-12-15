import { config, supabase, throwDb } from "../config.js";
import {
  isPlaceholderEntryMc,
  mergeMcTracking,
} from "../lib/callerMcMath.js";
import { evaluateDexQuality } from "./dexscreener.js";
import { fetchCallerTokenPricesBatch } from "./callerPriceTracker.js";
import {
  FORCE_REPRICE_SYMBOLS,
  entryLooksUnpriced,
  peakLooksFake,
} from "../lib/callerUntracked.js";
import {
  callNeedsGeckoPeakBackfill,
  estimateMcBoundsFromGecko,
  type GeckoMcBounds,
} from "./geckoCallPeak.js";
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
};

export { isPlaceholderEntryMc } from "../lib/callerMcMath.js";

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
  const liq = input.liquidityUsd ?? 0;
  if (current > 0 && current <= entry * 0.3) return true;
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
  calledAt: Date;
  minutesSinceCall: number;
  now: Date;
}): { winEligibleSince: Date | null; isWin: boolean } {
  if (input.isRug) {
    return { winEligibleSince: null, isWin: false };
  }
  const sustainMs = config.CALLER_WIN_SUSTAIN_MINUTES * 60 * 1000;
  let winEligibleSince = input.winEligibleSince;
  const hitDouble = input.entryMc > 0 && input.peakMc >= input.entryMc * 2;
  if (hitDouble) {
    if (!winEligibleSince) {
      winEligibleSince = input.now;
    }
  } else {
    winEligibleSince = null;
  }
  if (input.isWin) {
    return { winEligibleSince: input.winEligibleSince, isWin: true };
  }
  let isWin = false;
  if (hitDouble) {
    const matured = input.minutesSinceCall >= config.CALLER_WIN_SUSTAIN_MINUTES;
    if (matured) {
      const since =
        winEligibleSince ??
        new Date(input.calledAt.getTime() + sustainMs);
      return { winEligibleSince: since, isWin: true };
    }
    if (winEligibleSince && input.now.getTime() - winEligibleSince.getTime() >= sustainMs) {
      isWin = true;
    }
  }
  return { winEligibleSince, isWin };
}

function shouldReestablishMc(
  row: CallRow,
  livePair: string | null,
  repairPoolMc: boolean,
  entryMc: number,
  peakMc: number,
): boolean {
  if (repairPoolMc) return true;
  const sym = (row.token_symbol ?? "").toUpperCase();
  if (FORCE_REPRICE_SYMBOLS.has(sym)) return true;
  if (entryLooksUnpriced(entryMc)) return true;
  if (peakLooksFake(entryMc, peakMc)) return true;
  if (!row.pair_address && livePair) return true;
  if (livePair && row.pair_address && livePair !== row.pair_address) return true;
  return false;
}

function clampPeakToCap(entryMc: number, peakMc: number): number {
  if (!(entryMc > 0)) return peakMc;
  return Math.min(peakMc, entryMc * config.CALLER_MAX_PEAK_MULTIPLE);
}

export async function reconcileCallerCallPrices(options?: {
  maxAgeDays?: number;
  repairPoolMc?: boolean;
}): Promise<{
  updated: number;
  skippedNoDex: number;
  errors: number;
  restored: number;
  geckoPeaks: number;
  markedUntracked: number;
}> {
  const maxAgeDays = options?.maxAgeDays ?? 365;
  const repairPoolMc = options?.repairPoolMc === true;
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date();

  const rows = await supabase
    .from("caller_calls")
    .select(
      "id, caller_id, token_ca, token_symbol, token_name, entry_mc, peak_mc, current_mc, called_at, win_eligible_since, is_win, is_rug, is_high_risk, quality_passed, tracking_status, bond_tx_signature, pair_address, moderation_status, reject_reason",
    )
    .eq("is_demo", false)
    .gte("called_at", cutoff)
    .or(
      "moderation_status.eq.published,and(moderation_status.eq.rejected,reject_reason.eq.untracked_dead)",
    );
  if (rows.error) throwDb(rows.error, "load calls for price reconcile");

  const list = (rows.data ?? []) as CallRow[];
  if (!list.length) {
    return { updated: 0, skippedNoDex: 0, errors: 0, restored: 0, geckoPeaks: 0, markedUntracked: 0 };
  }

  const uniqueCas = [...new Set(list.map((r) => r.token_ca.trim()))];
  const prices = await fetchCallerTokenPricesBatch(uniqueCas);
  const touchedCallers = new Set<string>();
  let updated = 0;
  let skippedNoDex = 0;
  let errors = 0;
  let restored = 0;
  let geckoPeaks = 0;
  let markedUntracked = 0;
  const geckoBoundsCache = new Map<string, GeckoMcBounds>();

  for (const row of list) {
    const ca = row.token_ca.trim();
    const live = prices.get(ca);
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

    let priorWin = row.is_win;
    let priorWinEligible = row.win_eligible_since ? new Date(row.win_eligible_since) : null;
    let chartSustained2x = false;
    let chartWinSinceIso: string | null = null;

    let trackingStatus: "tracking" | "completed" | "untracked" =
      ageDays >= 7 ? "completed" : "tracking";

    if (live && live.tokenCa === ca) {
      currentMc = live.marketCapUsd;
      const priceUsd = live.priceUsd ?? 0;

      const reestablish = shouldReestablishMc(row, live.pairAddress, repairPoolMc, entryMc, peakMc);
      const useChart =
        priceUsd > 0 &&
        (reestablish || callNeedsGeckoPeakBackfill({ entryMc, peakMc, currentMc, calledAt }));

      if (reestablish) {
        priorWin = false;
        priorWinEligible = null;
        entryMc = currentMc;
        peakMc = currentMc;
      }

      if (useChart) {
        const boundsKey = `${ca}:${Math.floor(calledAt.getTime() / 1000)}:${live.pairAddress ?? ""}`;
        let bounds = geckoBoundsCache.get(boundsKey);
        if (!bounds) {
          bounds = await estimateMcBoundsFromGecko({
            tokenCa: ca,
            calledAt,
            currentMc,
            currentPriceUsd: priceUsd,
            pairAddress: live.pairAddress,
          });
          geckoBoundsCache.set(boundsKey, bounds);
        }
        if (bounds.entryMc && bounds.entryMc > 0) entryMc = bounds.entryMc;
        if (bounds.peakMc && bounds.peakMc > 0) {
          peakMc = Math.max(currentMc, bounds.peakMc);
          geckoPeaks += 1;
        }
        chartSustained2x = bounds.sustained2xWin;
        chartWinSinceIso = bounds.winEligibleSinceIso;
      } else if (!reestablish) {
        const merged = mergeMcTracking({
          storedEntry: entryMc,
          storedPeak: peakMc,
          liveCurrent: currentMc,
          calledAt,
          priceChange: live.priceChange,
          establishEntryFromLive: isPlaceholderEntryMc(entryMc),
        });
        entryMc = merged.entryMc;
        peakMc = merged.peakMc;
        currentMc = merged.currentMc;
      }

      peakMc = clampPeakToCap(entryMc, Math.max(peakMc, currentMc, entryMc));

      const quality = evaluateDexQuality(live);
      isHighRisk = quality.isHighRisk;
      qualityPassed = quality.qualityPassed;
      if (live.symbol) tokenSymbol = live.symbol;
      if (live.name) tokenName = live.name;

      if (entryLooksUnpriced(entryMc) || peakLooksFake(entryMc, peakMc)) {
        trackingStatus = "untracked";
        qualityPassed = false;
        priorWin = false;
        priorWinEligible = null;
        chartSustained2x = false;
        chartWinSinceIso = null;
      }
    } else {
      skippedNoDex += 1;
      trackingStatus = "untracked";
      qualityPassed = false;
      priorWin = false;
      priorWinEligible = null;
      chartSustained2x = false;
      chartWinSinceIso = null;
    }

    if (trackingStatus === "untracked") {
      markedUntracked += 1;
    }

    const isRug = evaluateCallerRug({
      entryMc,
      currentMc,
      liquidityUsd: live?.liquidityUsd ?? null,
      minutesSinceCall: minutesSince,
      hasDexData: Boolean(live),
    });

    let winEligibleSince: Date | null = priorWinEligible;
    let finalWin = priorWin;

    if (!isRug && chartSustained2x && chartWinSinceIso) {
      finalWin = true;
      winEligibleSince = new Date(chartWinSinceIso);
    } else {
      const win = recomputeWinState({
        entryMc,
        peakMc,
        winEligibleSince: priorWinEligible,
        isWin: priorWin,
        isRug,
        calledAt,
        minutesSinceCall: minutesSince,
        now,
      });
      finalWin = isRug ? false : win.isWin;
      winEligibleSince = isRug ? null : win.winEligibleSince;
    }

    const patchBody: Record<string, unknown> = {
      entry_mc: entryMc,
      peak_mc: peakMc,
      current_mc: currentMc,
      win_eligible_since: isRug ? null : winEligibleSince?.toISOString() ?? null,
      is_win: finalWin,
      is_rug: isRug,
      is_high_risk: isHighRisk,
      quality_passed: qualityPassed,
      tracking_status: trackingStatus,
      token_symbol: tokenSymbol,
      token_name: tokenName,
      moderation_status: live ? "published" : moderationStatus,
      reject_reason: live ? null : row.reject_reason,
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

  return { updated, skippedNoDex, errors, restored, geckoPeaks, markedUntracked };
}

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const result = await reconcileCallerCallPrices({ maxAgeDays: 365 });
  return { updated: result.updated, errors: result.errors + result.skippedNoDex };
}