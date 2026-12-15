/** Minimum MC (USD) for a call to appear on public profile/feed. */
export const PUBLIC_CALL_MIN_MC_USD = 250;

export function isPlaceholderEntryMc(entryMc: number): boolean {
  return entryMc > 0 && entryMc < 5_000;
}

export function shouldShowCallPublicly(entryMc: number, currentMc: number): boolean {
  return Math.max(entryMc, currentMc) >= PUBLIC_CALL_MIN_MC_USD;
}

type PriceChange = { m5?: number; h1?: number; h6?: number; h24?: number };

/**
 * Dex only exposes % change windows, not true ATH. Estimate a conservative recent peak
 * for ego-bait / leaderboard when we lack stored history.
 */
export function estimatePeakMcFromDexWindows(
  currentMc: number,
  calledAt: Date,
  priceChange: PriceChange | undefined,
): number {
  if (!(currentMc > 0) || !priceChange) return currentMc;
  const hoursSince = (Date.now() - calledAt.getTime()) / 3_600_000;
  let pct = 0;
  if (hoursSince <= 1 && typeof priceChange.h1 === "number") pct = Math.max(pct, priceChange.h1);
  if (hoursSince <= 6 && typeof priceChange.h6 === "number") pct = Math.max(pct, priceChange.h6);
  if (hoursSince <= 24 && typeof priceChange.h24 === "number") pct = Math.max(pct, priceChange.h24);
  if (hoursSince > 24 && typeof priceChange.h24 === "number") pct = priceChange.h24;

  if (pct > 0) {
    return currentMc * (1 + pct / 100);
  }
  if (pct < -5) {
    const prior = currentMc / (1 + pct / 100);
    return Math.max(currentMc, prior);
  }
  return currentMc;
}

export function mergeMcTracking(input: {
  storedEntry: number;
  storedPeak: number;
  liveCurrent: number;
  calledAt: Date;
  priceChange?: PriceChange;
  establishEntryFromLive: boolean;
}): { entryMc: number; peakMc: number; currentMc: number } {
  let entryMc = input.storedEntry;
  const currentMc = input.liveCurrent;

  if (input.establishEntryFromLive || entryMc <= 0 || isPlaceholderEntryMc(entryMc)) {
    if (currentMc > 0) entryMc = currentMc;
  }

  const estimatedPeak = estimatePeakMcFromDexWindows(currentMc, input.calledAt, input.priceChange);
  const peakMc = Math.max(input.storedPeak, currentMc, estimatedPeak, entryMc);

  return { entryMc, peakMc, currentMc };
}