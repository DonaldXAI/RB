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
 * for public stats when we lack stored history.
 */
export function estimatePeakMcFromDexWindows(
  currentMc: number,
  _calledAt: Date,
  priceChange: PriceChange | undefined,
): number {
  if (!(currentMc > 0) || !priceChange) return currentMc;

  const candidates = [currentMc];
  for (const pct of [priceChange.m5, priceChange.h1, priceChange.h6, priceChange.h24]) {
    if (typeof pct !== "number" || !Number.isFinite(pct) || pct === 0) continue;
    if (pct > 0) {
      candidates.push(currentMc * (1 + pct / 100));
    } else {
      candidates.push(currentMc / (1 + pct / 100));
    }
  }
  return Math.max(...candidates);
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