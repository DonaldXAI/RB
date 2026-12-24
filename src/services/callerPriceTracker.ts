/**
 * Single MC tracker for all caller flows (no-birdeye):
 *   current MC + liquidity  -> DexScreener (Jupiter Price API backup), MC = price x Helius on-chain supply
 *   call-time entry / peak  -> GeckoTerminal pool OHLCV x Helius supply
 */
import { HttpError } from "../config.js";
import { estimateMcBoundsFromChart } from "./chartCallMc.js";
import {
  type CallerMarketFetchOutcome,
  type CallerTokenSnapshot,
  evaluateCallerMarketQuality,
  fetchCallerMarketBatchWithOutcomes,
  fetchCallerMarketSnapshot,
} from "./callerMarketData.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";
import { peakLooksFake } from "../lib/callerUntracked.js";
import { MARKET_RULES } from "../lib/callerMarketRules.js";

/** Value exposed as /api/callers/config priceTrackingRule and priceTracking.selectionRule on priced rows. */
export const CALLER_PRICE_TRACKING_RULE = "geckoterminal_pool_mcap" as const;
export const CALLER_PRICE_DATA_SOURCE = "geckoterminal" as const;

export type CallerPriceSnapshot = CallerTokenSnapshot & {
  poolSelection: typeof CALLER_PRICE_TRACKING_RULE;
};

export const CALLER_PRICE_TRACKING_NOTE =
  "Current MC from DexScreener (Jupiter, then GeckoTerminal pool price) using on-chain supply. Entry/peak from GeckoTerminal pool price candles x on-chain supply at call time.";

export async function fetchCallerTokenPrice(tokenCa: string): Promise<CallerPriceSnapshot> {
  const snap = await fetchCallerMarketSnapshot(tokenCa);
  return { ...snap, poolSelection: CALLER_PRICE_TRACKING_RULE };
}

export async function fetchCallerPriceOutcomes(
  tokenCas: string[],
): Promise<Map<string, CallerMarketFetchOutcome>> {
  return fetchCallerMarketBatchWithOutcomes(tokenCas);
}

export async function fetchCallerTokenPricesBatch(
  tokenCas: string[],
): Promise<Map<string, CallerPriceSnapshot>> {
  const raw = await fetchCallerMarketBatchWithOutcomes(tokenCas);
  const out = new Map<string, CallerPriceSnapshot>();
  for (const [ca, outcome] of raw) {
    if (outcome.status === "ok") {
      out.set(ca, { ...outcome.snapshot, poolSelection: CALLER_PRICE_TRACKING_RULE });
    }
  }
  return out;
}

export function dexscreenerChartUrl(tokenCa: string, _pairAddress: string | null): string {
  return "https://dexscreener.com/solana/" + tokenCa;
}

/** Initial MC for a new or approved call — same rules as reconcile. */
export async function resolveMcForNewCallerCall(input: {
  tokenCa: string;
  calledAt: Date;
}): Promise<{
  snapshot: CallerPriceSnapshot;
  quality: ReturnType<typeof evaluateCallerMarketQuality>;
  entryMc: number;
  peakMc: number;
  currentMc: number;
  sustained2xWin: boolean;
  winEligibleSinceIso: string | null;
}> {
  const tokenCa = input.tokenCa.trim();
  if (!isValidSolanaMint(tokenCa)) throw new HttpError(400, "Invalid Solana token CA");

  const snapshot = await fetchCallerTokenPrice(tokenCa);
  const quality = evaluateCallerMarketQuality(snapshot);
  const currentMc = snapshot.marketCapUsd;
  let entryMc = currentMc;
  let peakMc = currentMc;
  let sustained2xWin = false;
  let winEligibleSinceIso: string | null = null;

  const bounds = await estimateMcBoundsFromChart({
    tokenCa,
    calledAt: input.calledAt,
    currentMc,
  });
  if (bounds.entryMc && bounds.entryMc > 0) entryMc = bounds.entryMc;
  peakMc = entryMc;
  /** bounds.peakMc already passes peakLooksFake (chartCallMc). */
  if (bounds.peakMc && bounds.peakMc > 0) peakMc = Math.max(peakMc, bounds.peakMc);
  sustained2xWin = bounds.sustained2xWin;
  winEligibleSinceIso = bounds.winEligibleSinceIso;

  /** Fold live MC into peak only when it is plausible vs entry and backed by a pool (no LUCI-style token MC). */
  const liq = snapshot.liquidityUsd;
  const currentTrusted =
    currentMc > 0 &&
    !peakLooksFake(entryMc, currentMc) &&
    liq !== null &&
    liq >= MARKET_RULES.minLiquidityUsd;
  peakMc = Math.max(peakMc, currentTrusted ? currentMc : 0, entryMc);
  return { snapshot, quality, entryMc, peakMc, currentMc, sustained2xWin, winEligibleSinceIso };
}
