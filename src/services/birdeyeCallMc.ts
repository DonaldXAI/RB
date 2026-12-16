import { config } from "../config.js";
import { assertBirdeyeConfigured } from "./birdeye.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";
import { peakLooksFake } from "../lib/callerUntracked.js";

const BIRDEYE_BASE = "https://public-api.birdeye.so";

export type BirdeyeMcBounds = {
  entryMc: number | null;
  peakMc: number | null;
  sustained2xWin: boolean;
  winEligibleSinceIso: string | null;
  /** True when Birdeye OHLCV was requested (even if it returned nothing). */
  attempted: boolean;
};

type McapCandle = { ts: number; open: number; high: number; close: number };

function clampPeakMc(entryMc: number, peakMc: number): number {
  if (!(entryMc > 0) || !(peakMc > 0)) return peakMc;
  return Math.min(peakMc, entryMc * config.CALLER_MAX_PEAK_MULTIPLE);
}

async function fetchMcapOhlcv(input: {
  tokenCa: string;
  timeFrom: number;
  timeTo: number;
  interval: string;
}): Promise<McapCandle[]> {
  assertBirdeyeConfigured();
  const qs = new URLSearchParams({
    address: input.tokenCa,
    type: input.interval,
    time_from: String(input.timeFrom),
    time_to: String(input.timeTo),
    chart_type: "mcap",
    currency: "usd",
    ui_amount_mode: "scaled",
    padding: "false",
    outlier: "true",
  });
  const url = `${BIRDEYE_BASE}/defi/v3/ohlcv?${qs}`;
  try {
    const response = await fetch(url, {
      headers: {
        "X-API-KEY": config.BIRDEYE_API_KEY!,
        "x-chain": "solana",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return [];
    const body = (await response.json()) as {
      success?: boolean;
      data?: { items?: Array<{ o?: number; h?: number; c?: number; unix_time?: number }> };
    };
    const items = body.data?.items ?? [];
    const candles: McapCandle[] = [];
    for (const row of items) {
      const ts = row.unix_time;
      const open = row.o;
      const high = row.h;
      const close = row.c;
      if (typeof ts === "number" && open! > 0 && high! > 0 && close! > 0) {
        candles.push({ ts, open: open!, high: high!, close: close! });
      }
    }
    candles.sort((a, b) => a.ts - b.ts);
    return candles;
  } catch {
    return [];
  }
}

function pickCandlesSinceCall(candles: McapCandle[], calledUnix: number, intervalSec: number): McapCandle[] {
  const since: McapCandle[] = [];
  for (const c of candles) {
    if (c.ts + intervalSec < calledUnix) continue;
    since.push(c);
  }
  return since.length ? since : candles.filter((c) => c.ts <= calledUnix).slice(-1);
}

function closeSpike(candles: McapCandle[], index: number): boolean {
  const c = candles[index]!;
  const prev = candles[index - 1];
  const next = candles[index + 1];
  if (!next) return false;
  const baseline = prev?.close ?? c.open;
  if (!(baseline > 0)) return false;
  return c.close > baseline * 2.5 && next.close < c.close * 0.45;
}

function analyzeMcapCandles(candles: McapCandle[], entryMc: number): {
  peakMc: number;
  sustained2xWin: boolean;
  winEligibleSinceIso: string | null;
} {
  const doubleThreshold = entryMc * 2;
  let peakClose = entryMc;
  let peakSustainedHigh = entryMc;
  let first2xCloseIso: string | null = null;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i]!;
    const next = candles[i + 1];
    const wickOk =
      c.high <= c.close * 1.15 || (next !== undefined && next.close >= c.high * 0.45);
    if (wickOk && c.high > peakSustainedHigh && !peakLooksFake(entryMc, c.high)) {
      peakSustainedHigh = c.high;
    }

    if (!closeSpike(candles, i) && !peakLooksFake(entryMc, c.close)) {
      peakClose = Math.max(peakClose, c.close);
      if (!first2xCloseIso && c.close >= doubleThreshold) {
        first2xCloseIso = new Date(c.ts * 1000).toISOString();
      }
    }
  }

  return {
    peakMc: trustedPeak(entryMc, Math.max(peakClose, peakSustainedHigh)),
    sustained2xWin: first2xCloseIso !== null,
    winEligibleSinceIso: first2xCloseIso,
  };
}

/** Never return a peak that fails the fake-peak check (LUCI-style token MC spikes, クマ-style 121× wicks). */
function trustedPeak(entryMc: number, peakMc: number): number {
  if (!(entryMc > 0)) return peakMc;
  const capped = clampPeakMc(entryMc, Math.max(peakMc, entryMc));
  if (peakLooksFake(entryMc, capped)) return entryMc;
  return capped;
}

/**
 * When the close-based peak is flat, allow a candle high only if it is CONFIRMED by an adjacent candle
 * (neighbour high ≥ 70% of it) and passes the fake-peak check. A lone raw wick is never a peak.
 * (Replaces the old peakFromCandleHighs fallback, which took the raw max wick and could restore
 * クマ's 121× wick.)
 */
function confirmedWickPeak(candles: McapCandle[], entryMc: number): number {
  let best = entryMc;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i]!;
    if (!(c.high > best)) continue;
    const prev = candles[i - 1];
    const next = candles[i + 1];
    const confirmed =
      (prev !== undefined && prev.high >= c.high * 0.7) ||
      (next !== undefined && next.high >= c.high * 0.7);
    if (!confirmed) continue;
    if (peakLooksFake(entryMc, c.high)) continue;
    best = c.high;
  }
  return trustedPeak(entryMc, best);
}

function intervalForCall(calledAt: Date): { type: string; seconds: number } {
  const ageHours = (Date.now() - calledAt.getTime()) / 3_600_000;
  if (ageHours <= 14 * 24) return { type: "5m", seconds: 300 };
  if (ageHours <= 90 * 24) return { type: "1H", seconds: 3600 };
  return { type: "4H", seconds: 14_400 };
}

/**
 * Entry = mcap OHLCV open at/after post time; peak from sustained highs; win on 5m-style close ≥ 2×.
 * `attempted` is true whenever Birdeye OHLCV was actually requested (used for the retry cooldown).
 * The returned peak always passes peakLooksFake (or equals entry).
 */
export async function estimateMcBoundsFromBirdeye(input: {
  tokenCa: string;
  calledAt: Date;
  currentMc: number;
}): Promise<BirdeyeMcBounds> {
  const empty: BirdeyeMcBounds = {
    entryMc: null,
    peakMc: null,
    sustained2xWin: false,
    winEligibleSinceIso: null,
    attempted: false,
  };
  const ca = input.tokenCa.trim();
  if (!isValidSolanaMint(ca)) return empty;

  const calledUnix = Math.floor(input.calledAt.getTime() / 1000);
  const { type, seconds } = intervalForCall(input.calledAt);
  const timeFrom = Math.max(0, calledUnix - seconds * 2);
  const timeTo = Math.floor(Date.now() / 1000);

  let candles = await fetchMcapOhlcv({ tokenCa: ca, timeFrom, timeTo, interval: type });
  if (!candles.length && type !== "5m") {
    candles = await fetchMcapOhlcv({
      tokenCa: ca,
      timeFrom,
      timeTo,
      interval: "5m",
    });
  }
  if (!candles.length) return { ...empty, attempted: true };

  let since = pickCandlesSinceCall(candles, calledUnix, seconds);
  let entryMc = since[0]!.open;
  let { peakMc, sustained2xWin, winEligibleSinceIso } = analyzeMcapCandles(since, entryMc);

  const ageHours = (Date.now() - input.calledAt.getTime()) / 3_600_000;
  if (peakMc <= entryMc * 1.001 && ageHours <= 72 && type === "5m") {
    const fineCandles = await fetchMcapOhlcv({
      tokenCa: ca,
      timeFrom: Math.max(0, calledUnix - 120),
      timeTo,
      interval: "1m",
    });
    if (fineCandles.length) {
      const fineSince = pickCandlesSinceCall(fineCandles, calledUnix, 60);
      const fineEntry = fineSince[0]!.open;
      const refined = analyzeMcapCandles(fineSince, fineEntry);
      /** Adopt 1m entry + peak ONLY when 1m produces a higher trusted (non-fake, non-flat) peak. */
      if (
        refined.peakMc > peakMc &&
        refined.peakMc > fineEntry * 1.001 &&
        !peakLooksFake(fineEntry, refined.peakMc)
      ) {
        since = fineSince;
        entryMc = fineEntry;
        peakMc = refined.peakMc;
        sustained2xWin = refined.sustained2xWin;
        winEligibleSinceIso = refined.winEligibleSinceIso;
      }
    }
  }

  if (peakMc <= entryMc * 1.001) {
    const wickPeak = confirmedWickPeak(since, entryMc);
    if (wickPeak > peakMc) peakMc = wickPeak;
  }

  /** Peak from OHLCV only — never fold in live token MC (prevents LUCI-style spikes). */
  return {
    entryMc,
    peakMc: trustedPeak(entryMc, peakMc),
    sustained2xWin,
    winEligibleSinceIso,
    attempted: true,
  };
}

/** Dex seed / stale row: peak never raised above entry (current may have moved). */
export function callNeedsChartPeakBackfill(input: {
  entryMc: number;
  peakMc: number;
  currentMc: number;
  calledAt: Date;
}): boolean {
  void input.calledAt;
  void input.currentMc;
  if (!(input.peakMc > 0) || input.peakMc < input.entryMc) return true;
  if (input.entryMc > 2 && input.peakMc === input.entryMc) return true;
  return false;
}