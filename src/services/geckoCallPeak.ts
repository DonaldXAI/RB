import { config } from "../config.js";
import { isValidSolanaMint } from "./dexscreener.js";

const GECKO_BASE = "https://api.geckoterminal.com/api/v2";
const GECKO_HEADERS = { Accept: "application/json;version=20230302" };

type OhlcvCandle = [number, number, number, number, number, number];

export type GeckoMcBounds = {
  entryMc: number | null;
  peakMc: number | null;
  /** Close price held >= 2× entry for at least one full 5m candle on the tracked pool. */
  sustained2xWin: boolean;
  /** ISO timestamp when 2× sustain was first seen on chart (if any). */
  winEligibleSinceIso: string | null;
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function geckoJson<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(`${GECKO_BASE}${path}`, {
      headers: GECKO_HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function resolvePoolAddress(tokenCa: string, preferredPairAddress: string | null): Promise<string | null> {
  if (preferredPairAddress && preferredPairAddress.length >= 32) {
    return preferredPairAddress;
  }
  type TopPools = { data?: Array<{ id?: string }> };
  const body = await geckoJson<{
    data?: { relationships?: { top_pools?: TopPools } };
  }>(`/networks/solana/tokens/${encodeURIComponent(tokenCa)}`);
  const id = body?.data?.relationships?.top_pools?.data?.[0]?.id;
  if (id) return id.replace(/^solana_/, "");
  return null;
}

async function fetchOhlcvList(
  poolAddress: string,
  timeframe: "minute" | "hour",
  aggregate: number,
  beforeTimestamp?: number,
): Promise<OhlcvCandle[]> {
  const qs = new URLSearchParams({
    aggregate: String(aggregate),
    limit: "1000",
  });
  if (beforeTimestamp) qs.set("before_timestamp", String(beforeTimestamp));
  const body = await geckoJson<{
    data?: { attributes?: { ohlcv_list?: OhlcvCandle[] } };
  }>(`/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/${timeframe}?${qs}`);
  return body?.data?.attributes?.ohlcv_list ?? [];
}

function mcFromPrice(priceUsd: number, currentMc: number, currentPriceUsd: number): number {
  return currentMc * (priceUsd / currentPriceUsd);
}

function clampPeakMc(entryMc: number, peakMc: number): number {
  if (!(entryMc > 0) || !(peakMc > 0)) return peakMc;
  const cap = entryMc * config.CALLER_MAX_PEAK_MULTIPLE;
  return Math.min(peakMc, cap);
}

type CandleUsd = { ts: number; open: number; high: number; close: number };

async function loadCandlesSinceCall(input: {
  tokenCa: string;
  calledAt: Date;
  pairAddress?: string | null;
}): Promise<CandleUsd[] | null> {
  const ca = input.tokenCa.trim();
  if (!isValidSolanaMint(ca)) return null;

  const pool = await resolvePoolAddress(ca, input.pairAddress ?? null);
  if (!pool) return null;

  const calledUnix = Math.floor(input.calledAt.getTime() / 1000);
  const ageHours = (Date.now() - input.calledAt.getTime()) / 3_600_000;
  const timeframe = ageHours <= 120 ? "minute" : "hour";
  const aggregate = timeframe === "minute" ? 5 : 1;

  const since: CandleUsd[] = [];
  let before: number | undefined;

  for (let page = 0; page < 10; page += 1) {
    await sleep(page > 0 ? 120 : 0);
    const candles = await fetchOhlcvList(pool, timeframe, aggregate, before);
    if (!candles.length) break;

    let oldest = Number.POSITIVE_INFINITY;
    for (const c of candles) {
      const ts = c[0];
      const open = c[1];
      const high = c[2];
      const close = c[4];
      oldest = Math.min(oldest, ts);
      if (ts < calledUnix) continue;
      if (open > 0 && high > 0 && close > 0) {
        since.push({ ts, open, high, close });
      }
    }

    if (oldest <= calledUnix) break;
    if (oldest === Number.POSITIVE_INFINITY) break;
    before = oldest;
  }

  since.sort((a, b) => a.ts - b.ts);
  return since.length ? since : null;
}

function analyzeCandles(candles: CandleUsd[], entryPriceUsd: number): {
  peakPriceUsd: number;
  sustained2xWin: boolean;
  winEligibleSinceIso: string | null;
} {
  const doubleThreshold = entryPriceUsd * 2;
  let peakClose = 0;
  let peakSustainedHigh = 0;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i]!;
    peakClose = Math.max(peakClose, c.close);

    const next = candles[i + 1];
    const wickOk =
      c.high <= c.close * 1.15 ||
      (next !== undefined && next.close >= c.high * 0.45);
    if (wickOk && c.high > peakSustainedHigh) peakSustainedHigh = c.high;

    if (c.close >= doubleThreshold) {
      return {
        peakPriceUsd: Math.max(peakClose, peakSustainedHigh),
        sustained2xWin: true,
        winEligibleSinceIso: new Date(c.ts * 1000).toISOString(),
      };
    }
  }

  return {
    peakPriceUsd: Math.max(peakClose, peakSustainedHigh),
    sustained2xWin: false,
    winEligibleSinceIso: null,
  };
}

/** Entry = OHLCV open at post time; peak = sustained closes/wicks; win if 5m close ≥ 2× entry. */
export async function estimateMcBoundsFromGecko(input: {
  tokenCa: string;
  calledAt: Date;
  currentMc: number;
  currentPriceUsd: number;
  pairAddress?: string | null;
}): Promise<GeckoMcBounds> {
  const empty: GeckoMcBounds = {
    entryMc: null,
    peakMc: null,
    sustained2xWin: false,
    winEligibleSinceIso: null,
  };
  if (!(input.currentMc > 0) || !(input.currentPriceUsd > 0)) return empty;

  const candles = await loadCandlesSinceCall(input);
  if (!candles?.length) return empty;

  const entryPriceUsd = candles[0]!.open;
  const { peakPriceUsd, sustained2xWin, winEligibleSinceIso } = analyzeCandles(candles, entryPriceUsd);

  let entryMc = mcFromPrice(entryPriceUsd, input.currentMc, input.currentPriceUsd);
  let peakMc = mcFromPrice(peakPriceUsd, input.currentMc, input.currentPriceUsd);
  entryMc = clampPeakMc(entryMc, entryMc);
  peakMc = clampPeakMc(entryMc, peakMc);
  peakMc = Math.max(peakMc, entryMc);

  return { entryMc, peakMc, sustained2xWin, winEligibleSinceIso };
}

export async function estimatePeakMcFromGeckoSinceCall(input: {
  tokenCa: string;
  calledAt: Date;
  currentMc: number;
  currentPriceUsd: number;
  pairAddress?: string | null;
}): Promise<number | null> {
  const bounds = await estimateMcBoundsFromGecko(input);
  return bounds.peakMc;
}

export function callNeedsGeckoPeakBackfill(input: {
  entryMc: number;
  peakMc: number;
  currentMc: number;
  calledAt: Date;
}): boolean {
  const ageMin = (Date.now() - input.calledAt.getTime()) / 60_000;
  return ageMin >= 15;
}

export const RECALC_SYMBOLS = new Set(["LAURA", "BEAT", "LUCI", "NOVA"]);