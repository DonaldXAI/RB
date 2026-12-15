/**
 * Single MC tracker for all caller flows (seed ingest, signed-in submit, cron reconcile).
 * Pool rule: highest USD liquidity on Solana where the mint is the **base** token (≥ min pool liq).
 */
import { HttpError } from "../config.js";
import { estimateMcBoundsFromGecko } from "./geckoCallPeak.js";
import {
  type DexScreenerTokenSnapshot,
  evaluateDexQuality,
  fetchDexScreenerToken,
  fetchDexScreenerTokensBatch,
  isValidSolanaMint,
} from "./dexscreener.js";

export type CallerPriceSnapshot = DexScreenerTokenSnapshot & {
  pairSide: "base";
  poolSelection: "max_liquidity_base";
};

export const CALLER_PRICE_TRACKING_NOTE =
  "MC from DexScreener on the highest-liquidity base-side pool (≥ $5k liquidity). Entry/peak use chart candles on that pool.";

export async function fetchCallerTokenPrice(tokenCa: string): Promise<CallerPriceSnapshot> {
  const snap = await fetchDexScreenerToken(tokenCa);
  return { ...snap, pairSide: "base", poolSelection: "max_liquidity_base" };
}

export async function fetchCallerTokenPricesBatch(
  tokenCas: string[],
): Promise<Map<string, CallerPriceSnapshot>> {
  const raw = await fetchDexScreenerTokensBatch(tokenCas);
  const out = new Map<string, CallerPriceSnapshot>();
  for (const [ca, snap] of raw) {
    out.set(ca, { ...snap, pairSide: "base", poolSelection: "max_liquidity_base" });
  }
  for (const ca of tokenCas) {
    if (out.has(ca.trim())) continue;
    try {
      const snap = await fetchCallerTokenPrice(ca);
      out.set(ca.trim(), snap);
    } catch {
      // leave missing
    }
  }
  return out;
}

export function dexscreenerChartUrl(tokenCa: string, pairAddress: string | null): string {
  if (pairAddress) return `https://dexscreener.com/solana/${pairAddress}`;
  return `https://dexscreener.com/solana/${tokenCa}`;
}

/** Initial MC for a new or approved call — same pool rules as reconcile. */
export async function resolveMcForNewCallerCall(input: {
  tokenCa: string;
  calledAt: Date;
}): Promise<{
  snapshot: CallerPriceSnapshot;
  quality: ReturnType<typeof evaluateDexQuality>;
  entryMc: number;
  peakMc: number;
  currentMc: number;
  sustained2xWin: boolean;
  winEligibleSinceIso: string | null;
}> {
  const tokenCa = input.tokenCa.trim();
  if (!isValidSolanaMint(tokenCa)) throw new HttpError(400, "Invalid Solana token CA");

  const snapshot = await fetchCallerTokenPrice(tokenCa);
  const quality = evaluateDexQuality(snapshot);
  const currentMc = snapshot.marketCapUsd;
  let entryMc = currentMc;
  let peakMc = currentMc;
  let sustained2xWin = false;
  let winEligibleSinceIso: string | null = null;

  const priceUsd = snapshot.priceUsd ?? 0;
  if (priceUsd > 0) {
    const bounds = await estimateMcBoundsFromGecko({
      tokenCa,
      calledAt: input.calledAt,
      currentMc,
      currentPriceUsd: priceUsd,
      pairAddress: snapshot.pairAddress,
    });
    if (bounds.entryMc && bounds.entryMc > 0) entryMc = bounds.entryMc;
    if (bounds.peakMc && bounds.peakMc > peakMc) peakMc = bounds.peakMc;
    sustained2xWin = bounds.sustained2xWin;
    winEligibleSinceIso = bounds.winEligibleSinceIso;
  }

  peakMc = Math.max(peakMc, currentMc, entryMc);
  return { snapshot, quality, entryMc, peakMc, currentMc, sustained2xWin, winEligibleSinceIso };
}