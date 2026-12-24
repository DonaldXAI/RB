/**
 * no-birdeye: call-time entry / peak from GeckoTerminal pool OHLCV (replaces birdeyeCallMc.ts).
 * GeckoTerminal candles are USD PRICE per token for one pool; market cap = price x on-chain supply (Helius).
 * The candle analysis (entry = open at/after the post, close/sustained-high peak, fake-peak guards, confirmed
 * wick fallback, optional 1m refinement) is unchanged from the Birdeye version.
 * Empty candles = nothing is returned (the row stays as it is / unpriced). Prices are never invented.
 */
import { config } from "../config.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";
import { peakLooksFake } from "../lib/callerUntracked.js";
import { fetchMintInfo } from "./heliusMint.js";
import { fetchTokenPriceCandles, GT_TIMEFRAMES, type GtTimeframe } from "./geckoTerminal.js";

export type ChartMcBounds = {
  entryMc: number | null;
  peakMc: number | null;
  sustained2xWin: boolean;
  winEligibleSinceIso: string | null;
  /**
   * True when GeckoTerminal answered (candles, empty candles, or no pool) — drives the retry cooldown
   * (chart_backfill_attempted_at). False on transport errors / rate-limit give-ups / missing supply, so the
   * row is retried on the next pass instead of waiting for the cooldown.
   */
  attempted: boolean;
  /** GeckoTerminal pool used (main pool). */
  poolAddress?: string | null;
};

/** @deprecated name kept for imports that still say BirdeyeMcBounds. */
export type BirdeyeMcBounds = ChartMcBounds;

type McapCandle = { ts: number; open: number; high: number; close: number };

function clampPeakMc(entryMc: number, peakMc: number): number {
  if (!(entryMc > 0) || !(peakMc > 0)) return peakMc;
  return Math.min(peakMc, entryMc * config.CALLER_MAX_PEAK_MULTIPLE);
}

type McapFetch = { status: "ok"; candles: McapCandle[]; poolAddress: string | null } | { status: "error" };

async function fetchMcapCandles(input: {
  tokenCa: string;
  calledUnix: number;
  tf: GtTimeframe;
  fromTs: number;
  toTs?: number;
  maxPages?: number;
}): Promise<McapFetch> {
  const mint = await fetchMintInfo(input.tokenCa);
  if (mint.status !== "ok") return { status: "error" };
  const supply = mint.info.supply;
  const res = await fetchTokenPriceCandles({
    mint: input.tokenCa,
    calledUnix: input.calledUnix,
    tf: input.tf,
    fromTs: input.fromTs,
    toTs: input.toTs,
    maxPages: input.maxPages,
  });
  if (res.status === "error") return { status: "error" };
  if (res.status === "no_pool") return { status: "ok", candles: [], poolAddress: null };
  const candles: McapCandle[] = [];
  for (const c of res.candles) {
    const open = c.open * supply;
    const high = c.high * supply;
    const close = c.close * supply;
    if (open > 0 && high > 0 && close > 0 && Number.isFinite(high)) {
      candles.push({ ts: c.ts, open, high, close });
    }
  }
  return { status: "ok", candles, poolAddress: res.poolAddress };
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

function intervalForCall(calledAt: Date): GtTimeframe {
  const ageHours = (Date.now() - calledAt.getTime()) / 3_600_000;
  if (ageHours <= 14 * 24) return GT_TIMEFRAMES["5m"];
  if (ageHours <= 90 * 24) return GT_TIMEFRAMES["1H"];
  return GT_TIMEFRAMES["4H"];
}

/** 1m refinement window: GeckoTerminal pages are 1000 candles, so refine over the first ~33 h after the call. */
const FINE_WINDOW_SEC = 2 * 1000 * 60;

/**
 * Entry = mcap open at/after post time; peak from sustained highs; win on 5m-style close >= 2x.
 * The returned peak always passes peakLooksFake (or equals entry).
 */
export async function estimateMcBoundsFromChart(input: {
  tokenCa: string;
  calledAt: Date;
  currentMc: number;
}): Promise<ChartMcBounds> {
  const empty: ChartMcBounds = {
    entryMc: null,
    peakMc: null,
    sustained2xWin: false,
    winEligibleSinceIso: null,
    attempted: false,
    poolAddress: null,
  };
  const ca = input.tokenCa.trim();
  if (!isValidSolanaMint(ca)) return empty;

  const calledUnix = Math.floor(input.calledAt.getTime() / 1000);
  const tf = intervalForCall(input.calledAt);
  const seconds = tf.seconds;
  const timeFrom = Math.max(0, calledUnix - seconds * 2);

  let res = await fetchMcapCandles({ tokenCa: ca, calledUnix, tf, fromTs: timeFrom });
  if (res.status === "error") return empty;
  let poolAddress = res.poolAddress;
  let candles = res.candles;
  if (!candles.length && tf.label !== "5m" && poolAddress) {
    /** Coarse series empty: try 5m, bounded (no 90-day 5m crawl on the free API). */
    const retry = await fetchMcapCandles({
      tokenCa: ca,
      calledUnix,
      tf: GT_TIMEFRAMES["5m"],
      fromTs: timeFrom,
      toTs: Math.min(Math.floor(Date.now() / 1000), calledUnix + 3 * 1000 * 300),
      maxPages: 3,
    });
    if (retry.status === "error") return empty;
    candles = retry.candles;
  }
  if (!candles.length) return { ...empty, attempted: true, poolAddress };

  let since = pickCandlesSinceCall(candles, calledUnix, seconds);
  let entryMc = since[0]!.open;
  let { peakMc, sustained2xWin, winEligibleSinceIso } = analyzeMcapCandles(since, entryMc);

  const ageHours = (Date.now() - input.calledAt.getTime()) / 3_600_000;
  if (peakMc <= entryMc * 1.001 && ageHours <= 72 && tf.label === "5m") {
    const fine = await fetchMcapCandles({
      tokenCa: ca,
      calledUnix,
      tf: GT_TIMEFRAMES["1m"],
      fromTs: Math.max(0, calledUnix - 120),
      toTs: Math.min(Math.floor(Date.now() / 1000), calledUnix + FINE_WINDOW_SEC),
      maxPages: 2,
    });
    const fineCandles = fine.status === "ok" ? fine.candles : [];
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
    poolAddress,
  };
}

/**
 * Background peak refresh for an already-priced call (incremental 5m candles from the in-memory cache).
 * The peak is measured as a MULTIPLE of the chart's own call-time open and applied to the STORED entry, so a
 * row priced on another basis (e.g. old Birdeye mcap) is never inflated by a supply-basis difference.
 * Returns null when there is nothing trustworthy (no candles, transport error, flat, fake).
 */
export async function chartPeakForPricedCall(input: {
  tokenCa: string;
  calledAt: Date;
  storedEntryMc: number;
}): Promise<{ peakMc: number; winEligibleSinceIso: string | null; attempted: boolean } | null> {
  const ca = input.tokenCa.trim();
  if (!isValidSolanaMint(ca) || !(input.storedEntryMc > 0)) return null;
  const calledUnix = Math.floor(input.calledAt.getTime() / 1000);
  const tf = GT_TIMEFRAMES["5m"];
  const res = await fetchMcapCandles({ tokenCa: ca, calledUnix, tf, fromTs: Math.max(0, calledUnix - tf.seconds * 2) });
  if (res.status === "error") return null;
  if (!res.candles.length) return { peakMc: 0, winEligibleSinceIso: null, attempted: true };
  const since = pickCandlesSinceCall(res.candles, calledUnix, tf.seconds);
  const chartEntry = since[0]!.open;
  /**
   * A stored entry on a different basis (1m open, old supply, stale seed) must not inherit the
   * chart multiple. max: 5m open ~$48k, stored entry ~$223k, 7.56× applied to $223k → fake $1.7M peak.
   */
  if (!(chartEntry > 0) || entryBasisMismatch(input.storedEntryMc, chartEntry)) {
    return { peakMc: 0, winEligibleSinceIso: null, attempted: true };
  }
  const analyzed = analyzeMcapCandles(since, chartEntry);
  let chartPeak = analyzed.peakMc;
  if (chartPeak <= chartEntry * 1.001) chartPeak = confirmedWickPeak(since, chartEntry);
  chartPeak = trustedPeak(chartEntry, chartPeak);
  if (!(chartPeak > chartEntry * 1.001)) return { peakMc: 0, winEligibleSinceIso: null, attempted: true };
  const multiple = chartPeak / chartEntry;
  const peakMc = input.storedEntryMc * multiple;
  if (peakLooksFake(input.storedEntryMc, peakMc)) return { peakMc: 0, winEligibleSinceIso: null, attempted: true };
  return { peakMc: clampPeakMc(input.storedEntryMc, peakMc), winEligibleSinceIso: analyzed.winEligibleSinceIso, attempted: true };
}

function entryBasisMismatch(storedEntry: number, chartEntry: number): boolean {
  if (!(storedEntry > 0) || !(chartEntry > 0)) return true;
  const hi = Math.max(storedEntry, chartEntry);
  const lo = Math.min(storedEntry, chartEntry);
  return hi / lo > config.CALLER_CHART_ENTRY_MISMATCH_RATIO;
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