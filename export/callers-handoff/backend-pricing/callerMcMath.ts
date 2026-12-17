/** Seed/fixup junk rows (~$1) or missing entry — not real sub-$5k calls. */
export function isPlaceholderEntryMc(entryMc: number): boolean {
  return !(entryMc > 0) || entryMc <= 2;
}

export function mergeMcTracking(input: {
  storedEntry: number;
  storedPeak: number;
  liveCurrent: number;
  calledAt: Date;
  establishEntryFromLive: boolean;
}): { entryMc: number; peakMc: number; currentMc: number } {
  let entryMc = input.storedEntry;
  const currentMc = input.liveCurrent;

  if (input.establishEntryFromLive && (entryMc <= 0 || isPlaceholderEntryMc(entryMc)) && currentMc > 0) {
    entryMc = currentMc;
  }

  const peakMc = Math.max(input.storedPeak, currentMc, entryMc);
  return { entryMc, peakMc, currentMc };
}