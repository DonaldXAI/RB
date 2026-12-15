import { config, supabase, throwDb } from "../config.js";
import {
  isPlaceholderEntryMc,
  mergeMcTracking,
  shouldShowCallPublicly,
} from "../lib/callerMcMath.js";
import { evaluateDexQuality, fetchDexScreenerTokensBatch } from "./dexscreener.js";
import { callNeedsGeckoPeakBackfill, estimatePeakMcFromGeckoSinceCall } from "./geckoCallPeak.js";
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

export async function reconcileCallerCallPrices(options?: {
  maxAgeDays?: number;
}): Promise<{ updated: number; skippedNoDex: number; errors: number; hidden: number; geckoPeaks: number }> {
  const maxAgeDays = options?.maxAgeDays ?? 90;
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
  if (!list.length) return { updated: 0, skippedNoDex: 0, errors: 0, hidden: 0, geckoPeaks: 0 };

  const uniqueCas = [...new Set(list.map((r) => r.token_ca.trim()))];
  const prices = await fetchDexScreenerTokensBatch(uniqueCas);
  const touchedCallers = new Set<string>();
  let updated = 0;
  let skippedNoDex = 0;
  let errors = 0;
  let hidden = 0;
  let geckoPeaks = 0;
  const geckoCache = new Map<string, number | null>();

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
    let moderationStatus = "published";

    if (live && live.tokenCa === ca) {
      const merged = mergeMcTracking({
        storedEntry: entryMc,
        storedPeak: peakMc,
        liveCurrent: live.marketCapUsd,
        calledAt,
        priceChange: live.priceChange,
        establishEntryFromLive: isPlaceholderEntryMc(entryMc),
      });
      entryMc = merged.entryMc;
      peakMc = merged.peakMc;
      currentMc = merged.currentMc;

      const quality = evaluateDexQuality(live);
      isHighRisk = quality.isHighRisk;
      qualityPassed = quality.qualityPassed;
      if (live.symbol) tokenSymbol = live.symbol;
      if (live.name) tokenName = live.name;

      const priceUsd = live.priceUsd ?? 0;
      if (
        priceUsd > 0 &&
        callNeedsGeckoPeakBackfill({ entryMc, peakMc, currentMc, calledAt })
      ) {
        const cacheKey = `${ca}:${Math.floor(calledAt.getTime() / 1000)}`;
        let geckoPeak = geckoCache.get(cacheKey);
        if (geckoPeak === undefined) {
          geckoPeak = await estimatePeakMcFromGeckoSinceCall({
            tokenCa: ca,
            calledAt,
            currentMc,
            currentPriceUsd: priceUsd,
            pairAddress: live.pairAddress,
          });
          geckoCache.set(cacheKey, geckoPeak);
        }
        if (geckoPeak && geckoPeak > peakMc) {
          peakMc = geckoPeak;
          geckoPeaks += 1;
        }
      }
    } else {
      skippedNoDex += 1;
      if (!shouldShowCallPublicly(entryMc, currentMc)) {
        moderationStatus = "rejected";
        hidden += 1;
      }
    }

    if (moderationStatus === "published" && !shouldShowCallPublicly(entryMc, currentMc)) {
      moderationStatus = "rejected";
      hidden += 1;
    }

    const isRug =
      moderationStatus === "published"
        ? evaluateCallerRug({
            entryMc,
            currentMc,
            liquidityUsd: live?.liquidityUsd ?? null,
            minutesSinceCall: minutesSince,
            hasDexData: Boolean(live),
          })
        : false;

    const win = recomputeWinState({
      entryMc,
      peakMc,
      winEligibleSince: row.win_eligible_since ? new Date(row.win_eligible_since) : null,
      isWin: row.is_win,
      isRug,
      calledAt,
      minutesSinceCall: minutesSince,
      now,
    });

    let finalWin = isRug ? false : win.isWin;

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
      moderation_status: moderationStatus,
      ...(moderationStatus === "rejected" ? { reject_reason: "untracked_dead" } : {}),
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

  return { updated, skippedNoDex, errors, hidden, geckoPeaks };
}

export async function updateTrackingCallerCalls(): Promise<{ updated: number; errors: number }> {
  const result = await reconcileCallerCallPrices({ maxAgeDays: 90 });
  return { updated: result.updated, errors: result.errors + result.skippedNoDex };
}