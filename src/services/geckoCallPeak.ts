import { isValidSolanaMint } from "./dexscreener.js";

const GECKO_BASE = "https://api.geckoterminal.com/api/v2";
const GECKO_HEADERS = { Accept: "application/json;version=20230302" };

type OhlcvCandle = [number, number, number, number, number, number];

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

/**
 * Estimate peak MC since `calledAt` using GeckoTerminal OHLCV highs on the Dex pool.
 * Assumes MC scales with token USD price (fixed supply over the window).
 */
export async function estimatePeakMcFromGeckoSinceCall(input: {
  tokenCa: string;
  calledAt: Date;
  currentMc: number;
  currentPriceUsd: number;
  pairAddress?: string | null;
}): Promise<number | null> {
  const ca = input.tokenCa.trim();
  if (!isValidSolanaMint(ca) || !(input.currentMc > 0) || !(input.currentPriceUsd > 0)) {
    return null;
  }

  const pool = await resolvePoolAddress(ca, input.pairAddress ?? null);
  if (!pool) return null;

  const calledUnix = Math.floor(input.calledAt.getTime() / 1000);
  const ageHours = (Date.now() - input.calledAt.getTime()) / 3_600_000;
  const timeframe = ageHours <= 72 ? "minute" : "hour";
  const aggregate = timeframe === "minute" ? 5 : 1;

  let maxHigh = 0;
  let before: number | undefined;
  for (let page = 0; page < 8; page += 1) {
    await sleep(page > 0 ? 120 : 0);
    const candles = await fetchOhlcvList(pool, timeframe, aggregate, before);
    if (!candles.length) break;

    let oldest = Number.POSITIVE_INFINITY;
    for (const c of candles) {
      const ts = c[0];
      const high = c[2];
      if (ts < calledUnix) continue;
      if (typeof high === "number" && high > maxHigh) maxHigh = high;
      oldest = Math.min(oldest, ts);
    }

    if (oldest <= calledUnix) break;
    if (oldest === Number.POSITIVE_INFINITY) break;
    before = oldest;
  }

  if (!(maxHigh > 0)) return null;

  const peakMc = input.currentMc * (maxHigh / input.currentPriceUsd);
  if (!Number.isFinite(peakMc) || peakMc <= 0) return null;
  return peakMc;
}

export function callNeedsGeckoPeakBackfill(input: {
  entryMc: number;
  peakMc: number;
  currentMc: number;
  calledAt: Date;
}): boolean {
  const entry = input.entryMc;
  const peak = input.peakMc;
  const current = input.currentMc;
  if (!(entry >= 250)) return false;
  const ageMin = (Date.now() - input.calledAt.getTime()) / 60_000;
  if (ageMin < 30) return false;

  const flatVsEntry = peak <= entry * 1.02;
  const flatVsCurrent = peak <= current * 1.02;
  const neverHitWin = peak < entry * 1.95;
  return (flatVsEntry && flatVsCurrent) || (neverHitWin && flatVsEntry);
}