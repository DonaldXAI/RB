/**
 * GeckoTerminal public API client (free, no key) — historical pool OHLCV for caller entry / peak / chart.
 *
 * Rate limiting: the free tier is ~30 requests/minute per IP. Every request goes through ONE paced queue
 * (GECKOTERMINAL_MIN_INTERVAL_MS between requests, default 2500 ms ≈ 24/min) and is retried with exponential
 * backoff on HTTP 429 / 5xx / network errors (Retry-After honoured; a 429 also pauses the whole queue).
 *
 * Candles are cached in memory per pool + timeframe and refreshed incrementally (only candles newer than the
 * last cached candle are requested). Token pool lists are cached for 6 h. Nothing here is called from public
 * page loads — only from the background reconcile, admin repair, and call ingest/approval.
 */
import { config } from "../config.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";

export type PriceCandle = {
  /** Candle open time (unix seconds). */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
};

export type GtTimeframe = {
  timeframe: "minute" | "hour" | "day";
  aggregate: number;
  seconds: number;
  label: string;
};

export const GT_TIMEFRAMES = {
  "1m": { timeframe: "minute", aggregate: 1, seconds: 60, label: "1m" },
  "5m": { timeframe: "minute", aggregate: 5, seconds: 300, label: "5m" },
  "15m": { timeframe: "minute", aggregate: 15, seconds: 900, label: "15m" },
  "1H": { timeframe: "hour", aggregate: 1, seconds: 3600, label: "1H" },
  "4H": { timeframe: "hour", aggregate: 4, seconds: 14_400, label: "4H" },
  "1D": { timeframe: "day", aggregate: 1, seconds: 86_400, label: "1D" },
} as const satisfies Record<string, GtTimeframe>;

export type GtPool = {
  address: string;
  dexId: string | null;
  baseMint: string;
  quoteMint: string | null;
  reserveUsd: number;
  /** USD price of the base token on this pool; 0 when GeckoTerminal has no print. */
  priceUsd: number;
  /** unix seconds, null when unknown */
  createdAt: number | null;
};

type GtResult<T> = { status: "ok"; data: T } | { status: "not_found" } | { status: "error"; httpStatus: number | null };

const OHLCV_PAGE_LIMIT = 1000;
const POOLS_TTL_MS = 6 * 60 * 60_000;
const POOLS_EMPTY_TTL_MS = 60 * 60_000;
const CANDLE_CACHE_MAX_ENTRIES = 150;
/** Do not re-request the newest candles of the same series more often than this (in-pass reuse across calls). */
const CANDLE_MIN_REFETCH_MS = 60_000;

/* ------------------------------------------------------------------ paced queue */

let queueTail: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;
let pausedUntil = 0;

export const geckoTerminalStats = {
  requests: 0,
  rateLimited: 0,
  serverErrors: 0,
  networkErrors: 0,
  lastErrorAt: null as string | null,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function paced<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueTail.then(async () => {
    const readyAt = Math.max(lastRequestAt + config.GECKOTERMINAL_MIN_INTERVAL_MS, pausedUntil);
    const wait = readyAt - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    return fn();
  });
  queueTail = run.catch(() => undefined);
  return run;
}

function backoffMs(attempt: number, retryAfterHeader: string | null): number {
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN;
  const base = Math.min(60_000, 5_000 * 2 ** attempt);
  const fromHeader = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 0;
  return Math.max(base, fromHeader) + Math.floor(Math.random() * 500);
}

async function gtGet<T>(path: string, query: Record<string, string | number> = {}): Promise<GtResult<T>> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) qs.set(k, String(v));
  const url = config.GECKOTERMINAL_BASE_URL + path + (qs.size ? "?" + qs.toString() : "");
  const maxRetries = config.GECKOTERMINAL_MAX_RETRIES;
  let lastStatus: number | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let response: Response | null = null;
    try {
      response = await paced(() =>
        fetch(url, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        }),
      );
      geckoTerminalStats.requests += 1;
    } catch {
      geckoTerminalStats.networkErrors += 1;
      geckoTerminalStats.lastErrorAt = new Date().toISOString();
      if (attempt < maxRetries) await sleep(backoffMs(attempt, null));
      continue;
    }

    lastStatus = response.status;
    if (response.ok) {
      try {
        return { status: "ok", data: (await response.json()) as T };
      } catch {
        return { status: "error", httpStatus: response.status };
      }
    }
    if (response.status === 404) return { status: "not_found" };

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable) return { status: "error", httpStatus: response.status };

    const wait = backoffMs(attempt, response.headers.get("retry-after"));
    if (response.status === 429) {
      geckoTerminalStats.rateLimited += 1;
      /** Pause the whole queue, not just this request. */
      pausedUntil = Math.max(pausedUntil, Date.now() + wait);
    } else {
      geckoTerminalStats.serverErrors += 1;
    }
    geckoTerminalStats.lastErrorAt = new Date().toISOString();
    if (attempt < maxRetries) await sleep(wait);
  }
  console.warn("[geckoterminal] giving up after retries", path, lastStatus);
  return { status: "error", httpStatus: lastStatus };
}

/* ------------------------------------------------------------------ pools */

type GtPoolJson = {
  attributes?: {
    address?: string;
    reserve_in_usd?: string | number | null;
    pool_created_at?: string | null;
    base_token_price_usd?: string | number | null;
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
};

function positiveUsd(raw: string | number | null | undefined): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function stripNetwork(id: string | undefined): string | null {
  if (!id) return null;
  return id.startsWith("solana_") ? id.slice("solana_".length) : id;
}

const poolsCache = new Map<string, { pools: GtPool[]; expiresAt: number }>();

export type PoolsOutcome = { status: "ok"; pools: GtPool[] } | { status: "error" };

export type GtSpot = {
  priceUsd: number;
  reserveUsd: number;
  poolAddress: string;
};

/**
 * Latest USD price of the mint from its highest-reserve base-side pool.
 * Token `price_usd` is preferred; when that field is empty, the pool's own
 * `base_token_price_usd` is used (Vibed / delisted mints often have a pool print and a null token price).
 * Used only as a current-MC fallback when DexScreener and Jupiter have no market.
 */
export async function fetchTokenSpotFromGecko(mint: string): Promise<
  { status: "ok"; spot: GtSpot } | { status: "unavailable" } | { status: "error" }
> {
  const ca = mint.trim();
  if (!isValidSolanaMint(ca)) return { status: "unavailable" };
  const res = await gtGet<{
    data?: { attributes?: { price_usd?: string | number | null } };
  }>("/networks/solana/tokens/" + encodeURIComponent(ca), {});
  if (res.status === "error") return { status: "error" };
  const pools = await fetchTokenPools(ca);
  if (pools.status === "error") return { status: "error" };
  const priced = pools.pools.find((p) => p.priceUsd > 0) ?? pools.pools[0];
  if (!priced) return { status: "unavailable" };
  const tokenPrice = res.status === "ok" ? positiveUsd(res.data.data?.attributes?.price_usd) : 0;
  const priceUsd = tokenPrice > 0 ? tokenPrice : priced.priceUsd;
  if (!(priceUsd > 0)) return { status: "unavailable" };
  return {
    status: "ok",
    spot: { priceUsd, reserveUsd: priced.reserveUsd, poolAddress: priced.address },
  };
}

/**
 * Solana pools where this mint is the BASE token (GeckoTerminal top pools, page 1), highest reserve first.
 * Pools where the mint is only the quote side (e.g. "AS / PUMPC") are ignored: they price the other token.
 * Dead launchpad pools (pump.fun bonding curve, reserve 0) are kept — they carry pre-migration candles.
 */
export async function fetchTokenPools(mint: string): Promise<PoolsOutcome> {
  const ca = mint.trim();
  if (!isValidSolanaMint(ca)) return { status: "ok", pools: [] };
  const cached = poolsCache.get(ca);
  if (cached && cached.expiresAt > Date.now()) return { status: "ok", pools: cached.pools };

  const res = await gtGet<{ data?: GtPoolJson[] }>(
    "/networks/solana/tokens/" + encodeURIComponent(ca) + "/pools",
    { page: 1 },
  );
  if (res.status === "not_found") {
    poolsCache.set(ca, { pools: [], expiresAt: Date.now() + POOLS_EMPTY_TTL_MS });
    return { status: "ok", pools: [] };
  }
  if (res.status === "error") return { status: "error" };

  const pools: GtPool[] = [];
  for (const row of res.data.data ?? []) {
    const address = row.attributes?.address?.trim();
    const baseMint = stripNetwork(row.relationships?.base_token?.data?.id);
    if (!address || baseMint !== ca) continue;
    const reserve = Number(row.attributes?.reserve_in_usd ?? 0);
    const createdMs = row.attributes?.pool_created_at ? Date.parse(row.attributes.pool_created_at) : Number.NaN;
    pools.push({
      address,
      dexId: row.relationships?.dex?.data?.id ?? null,
      baseMint,
      quoteMint: stripNetwork(row.relationships?.quote_token?.data?.id),
      reserveUsd: Number.isFinite(reserve) && reserve > 0 ? reserve : 0,
      priceUsd: positiveUsd(row.attributes?.base_token_price_usd),
      createdAt: Number.isFinite(createdMs) ? Math.floor(createdMs / 1000) : null,
    });
  }
  pools.sort((a, b) => b.reserveUsd - a.reserveUsd);
  poolsCache.set(ca, { pools, expiresAt: Date.now() + (pools.length ? POOLS_TTL_MS : POOLS_EMPTY_TTL_MS) });
  return { status: "ok", pools };
}

/**
 * Pools to chart a call: the main pool (highest reserve) and, when the main pool did not exist yet at the call
 * time (e.g. pump.fun token called before it migrated to PumpSwap), the pool that was live at the call time
 * (bonding curve / launchpad pool). Candles are stitched: predecessor before the main pool's creation.
 */
export function selectChartPools(pools: GtPool[], calledUnix: number): { main: GtPool; predecessor: GtPool | null } | null {
  if (!pools.length) return null;
  const main = pools[0]!;
  if (main.createdAt === null || main.createdAt <= calledUnix) return { main, predecessor: null };
  const older = pools
    .filter((p) => p.address !== main.address && p.createdAt !== null && p.createdAt <= calledUnix)
    .sort((a, b) => b.reserveUsd - a.reserveUsd || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return { main, predecessor: older[0] ?? null };
}

/* ------------------------------------------------------------------ OHLCV */

type OhlcvJson = { data?: { attributes?: { ohlcv_list?: Array<Array<number | string>> } } };

function parseOhlcv(body: OhlcvJson): PriceCandle[] {
  const out: PriceCandle[] = [];
  for (const row of body.data?.attributes?.ohlcv_list ?? []) {
    const [ts, o, h, l, c, v] = row.map((x) => Number(x));
    if (
      Number.isFinite(ts) &&
      (o as number) > 0 &&
      (h as number) > 0 &&
      (l as number) > 0 &&
      (c as number) > 0
    ) {
      out.push({ ts: ts!, open: o!, high: h!, low: l!, close: c!, volumeUsd: Number.isFinite(v) ? v! : 0 });
    }
  }
  return out;
}

export type CandlesOutcome = { status: "ok"; candles: PriceCandle[] } | { status: "error" };

/** One page: up to 1000 candles with open time < beforeTs, USD price of 'mint' (newest first from API; returned ascending). */
async function fetchOhlcvPage(pool: string, mint: string, tf: GtTimeframe, beforeTs: number, limit: number): Promise<CandlesOutcome> {
  const res = await gtGet<OhlcvJson>(
    "/networks/solana/pools/" + encodeURIComponent(pool) + "/ohlcv/" + tf.timeframe,
    {
      aggregate: tf.aggregate,
      before_timestamp: Math.floor(beforeTs),
      limit: Math.max(1, Math.min(OHLCV_PAGE_LIMIT, Math.ceil(limit))),
      currency: "usd",
      token: mint,
    },
  );
  if (res.status === "not_found") return { status: "ok", candles: [] };
  if (res.status === "error") return { status: "error" };
  return { status: "ok", candles: parseOhlcv(res.data).sort((a, b) => a.ts - b.ts) };
}

/** Walk backwards from toTs until fromTs is covered (or the pool has no older data / maxPages reached). */
async function fetchRangeBackward(
  pool: string,
  mint: string,
  tf: GtTimeframe,
  fromTs: number,
  toTs: number,
  maxPages: number,
): Promise<CandlesOutcome> {
  const byTs = new Map<number, PriceCandle>();
  let before = toTs + tf.seconds;
  for (let page = 0; page < maxPages; page += 1) {
    const need = Math.ceil((before - fromTs) / tf.seconds) + 1;
    const res = await fetchOhlcvPage(pool, mint, tf, before, Math.min(OHLCV_PAGE_LIMIT, need));
    if (res.status === "error") return res;
    for (const c of res.candles) byTs.set(c.ts, c);
    const oldest = res.candles[0]?.ts;
    /** Fewer rows than asked = no older data (GeckoTerminal skips empty intervals). */
    if (oldest === undefined || oldest <= fromTs || res.candles.length < Math.min(OHLCV_PAGE_LIMIT, need)) break;
    before = oldest;
  }
  return { status: "ok", candles: [...byTs.values()].sort((a, b) => a.ts - b.ts) };
}

type CandleCacheEntry = { candles: PriceCandle[]; coveredFrom: number; fetchedAt: number };
const candleCache = new Map<string, CandleCacheEntry>();

function cachePut(key: string, entry: CandleCacheEntry): void {
  candleCache.delete(key);
  candleCache.set(key, entry);
  while (candleCache.size > CANDLE_CACHE_MAX_ENTRIES) {
    const oldestKey = candleCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    candleCache.delete(oldestKey);
  }
}

/**
 * Candles for a pool from fromTs to now. Cached per pool + timeframe; later calls only fetch candles newer than
 * the last cached candle (the last one is re-fetched because it may have been incomplete).
 */
export async function fetchPoolCandlesSince(input: {
  pool: string;
  mint: string;
  tf: GtTimeframe;
  fromTs: number;
  maxPages?: number;
}): Promise<CandlesOutcome> {
  const { pool, mint, tf } = input;
  const maxPages = input.maxPages ?? 6;
  const key = pool + ":" + mint + ":" + tf.label;
  const nowTs = Math.floor(Date.now() / 1000);
  const hit = candleCache.get(key);

  if (hit && hit.coveredFrom <= input.fromTs) {
    if (Date.now() - hit.fetchedAt >= CANDLE_MIN_REFETCH_MS) {
      const last = hit.candles[hit.candles.length - 1]?.ts ?? hit.coveredFrom;
      const res = await fetchRangeBackward(pool, mint, tf, last, nowTs, maxPages);
      if (res.status === "error") {
        /** Serve what we have; the next pass retries the incremental fetch. */
        return { status: "ok", candles: hit.candles.filter((c) => c.ts >= input.fromTs - tf.seconds) };
      }
      const merged = new Map<number, PriceCandle>();
      for (const c of hit.candles) merged.set(c.ts, c);
      for (const c of res.candles) merged.set(c.ts, c);
      hit.candles = [...merged.values()].sort((a, b) => a.ts - b.ts);
      hit.fetchedAt = Date.now();
      cachePut(key, hit);
    }
    return { status: "ok", candles: hit.candles.filter((c) => c.ts >= input.fromTs - tf.seconds) };
  }

  const res = await fetchRangeBackward(pool, mint, tf, input.fromTs, nowTs, maxPages);
  if (res.status === "error") return res;
  cachePut(key, { candles: res.candles, coveredFrom: input.fromTs, fetchedAt: Date.now() });
  return res;
}

/** Bounded window [fromTs, toTs] (not cached) — used for the 1m entry refinement. */
export async function fetchPoolCandlesWindow(input: {
  pool: string;
  mint: string;
  tf: GtTimeframe;
  fromTs: number;
  toTs: number;
  maxPages?: number;
}): Promise<CandlesOutcome> {
  const res = await fetchRangeBackward(input.pool, input.mint, input.tf, input.fromTs, input.toTs, input.maxPages ?? 2);
  if (res.status === "error") return res;
  return { status: "ok", candles: res.candles.filter((c) => c.ts >= input.fromTs - input.tf.seconds && c.ts <= input.toTs) };
}

/**
 * USD price candles for a token from fromTs to now, stitched across the predecessor (pre-migration) pool and
 * the main pool. status "no_pool" = GeckoTerminal has no pool where this mint is the base token.
 */
export async function fetchTokenPriceCandles(input: {
  mint: string;
  calledUnix: number;
  tf: GtTimeframe;
  fromTs: number;
  /** When set, fetch a bounded window (no cache) instead of fromTs → now. */
  toTs?: number;
  maxPages?: number;
}): Promise<{ status: "ok"; candles: PriceCandle[]; poolAddress: string } | { status: "no_pool" } | { status: "error" }> {
  const pools = await fetchTokenPools(input.mint);
  if (pools.status === "error") return { status: "error" };
  const pick = selectChartPools(pools.pools, input.calledUnix);
  if (!pick) return { status: "no_pool" };

  const load = (pool: string) =>
    input.toTs !== undefined
      ? fetchPoolCandlesWindow({ pool, mint: input.mint, tf: input.tf, fromTs: input.fromTs, toTs: input.toTs, maxPages: input.maxPages })
      : fetchPoolCandlesSince({ pool, mint: input.mint, tf: input.tf, fromTs: input.fromTs, maxPages: input.maxPages });

  const main = await load(pick.main.address);
  if (main.status === "error") return { status: "error" };
  if (!pick.predecessor || pick.main.createdAt === null) {
    return { status: "ok", candles: main.candles, poolAddress: pick.main.address };
  }
  const switchTs = pick.main.createdAt;
  const pre = await load(pick.predecessor.address);
  if (pre.status === "error") return { status: "error" };
  const stitched = [
    ...pre.candles.filter((c) => c.ts < switchTs),
    ...main.candles.filter((c) => c.ts >= switchTs),
  ].sort((a, b) => a.ts - b.ts);
  return { status: "ok", candles: stitched, poolAddress: pick.main.address };
}
