/**
 * Single MC tracker for all caller flows — Birdeye token mcap + mcap OHLCV.
 */
import { HttpError } from "../config.js";
import { estimateMcBoundsFromBirdeye } from "./birdeyeCallMc.js";
import {
  type BirdeyeTokenSnapshot,
  evaluateCallerMarketQuality,
  fetchBirdeyeToken,
  fetchBirdeyeTokensBatch,
} from "./birdeye.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";

export type CallerPriceSnapshot = BirdeyeTokenSnapshot & {
  poolSelection: "birdeye_token_mcap";
};

export const CALLER_PRICE_TRACKING_NOTE =
  "MC from Birdeye (token-level market cap and liquidity). Entry/peak from Birdeye mcap OHLCV at call time.";

export async function fetchCallerTokenPrice(tokenCa: string): Promise<CallerPriceSnapshot> {
  const snap = await fetchBirdeyeToken(tokenCa);
  return { ...snap, poolSelection: "birdeye_token_mcap" };
}

export async function fetchCallerTokenPricesBatch(
  tokenCas: string[],
): Promise<Map<string, CallerPriceSnapshot>> {
  const raw = await fetchBirdeyeTokensBatch(tokenCas);
  const out = new Map<string, CallerPriceSnapshot>();
  for (const [ca, snap] of raw) {
    out.set(ca, { ...snap, poolSelection: "birdeye_token_mcap" });
  }
  return out;
}

export function dexscreenerChartUrl(tokenCa: string, _pairAddress: string | null): string {
  return `https://dexscreener.com/solana/${tokenCa}`;
}

export function birdeyeTokenUrl(tokenCa: string): string {
  return `https://birdeye.so/token/${tokenCa}?chain=solana`;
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

  const bounds = await estimateMcBoundsFromBirdeye({
    tokenCa,
    calledAt: input.calledAt,
    currentMc,
  });
  if (bounds.entryMc && bounds.entryMc > 0) entryMc = bounds.entryMc;
  if (bounds.peakMc && bounds.peakMc > 0) peakMc = Math.max(peakMc, bounds.peakMc);
  sustained2xWin = bounds.sustained2xWin;
  winEligibleSinceIso = bounds.winEligibleSinceIso;

  peakMc = Math.max(peakMc, currentMc, entryMc);
  return { snapshot, quality, entryMc, peakMc, currentMc, sustained2xWin, winEligibleSinceIso };
}