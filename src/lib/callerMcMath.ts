/** Legacy ingest placeholder: entry set from first live snapshot below measured floor. */
export function isPlaceholderEntryMc(entryMc: number): boolean {
  return entryMc > 0 && entryMc < 5_000;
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

  if (input.establishEntryFromLive || entryMc <= 0 || isPlaceholderEntryMc(entryMc)) {
    if (currentMc > 0) entryMc = currentMc;
  }

  const peakMc = Math.max(input.storedPeak, currentMc, entryMc);
  return { entryMc, peakMc, currentMc };
}