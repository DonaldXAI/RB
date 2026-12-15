import { HttpError, config } from "../config.js";

export type DexScreenerTokenSnapshot = {
  tokenCa: string;
  symbol: string | null;
  name: string | null;
  marketCapUsd: number;
  priceUsd: number | null;
  liquidityUsd: number | null;
  pairAddress: string | null;
  pairCreatedAt: number | null;
  priceChange: { m5?: number; h1?: number; h6?: number; h24?: number };
  source: "dexscreener";
};

type DexToken = { address?: string; symbol?: string; name?: string };

type DexPair = {
  chainId?: string;
  dexId?: string;
  labels?: string[];
  pairAddress?: string;
  marketCap?: number;
  fdv?: number;
  priceUsd?: string | number;
  liquidity?: { usd?: number };
  pairCreatedAt?: number;
  priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
  baseToken?: DexToken;
  quoteToken?: DexToken;
};

/** Bonding-curve / pump.fun style pairs — not used for caller MC (use graduated AMM only). */
export function isPumpStylePair(pair: DexPair): boolean {
  const dex = (pair.dexId ?? "").toLowerCase();
  if (dex.includes("pump")) return true;
  return (pair.labels ?? []).some((l) => /pump|launchlab|bonding/i.test(l));
}

const BASE58_CA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaMint(ca: string): boolean {
  return BASE58_CA.test(ca.trim());
}

function pickMarketCapUsd(pair: DexPair | undefined): number | null {
  if (!pair) return null;
  const mc = pair.marketCap;
  if (typeof mc === "number" && Number.isFinite(mc) && mc > 0) return mc;
  return null;
}

function pickLiquidityUsd(pair: DexPair | undefined): number | null {
  const v = pair?.liquidity?.usd;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  return null;
}

function pickPriceUsd(pair: DexPair | undefined): number | null {
  const raw = pair?.priceUsd;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number.parseFloat(raw) : NaN;
  if (Number.isFinite(n) && n > 0) return n;
  return null;
}

function tokenMetaForMint(pair: DexPair, tokenCa: string): { symbol: string | null; name: string | null } {
  const ca = tokenCa.trim();
  if (pair.baseToken?.address === ca) {
    return { symbol: pair.baseToken.symbol ?? null, name: pair.baseToken.name ?? null };
  }
  if (pair.quoteToken?.address === ca) {
    return { symbol: pair.quoteToken.symbol ?? null, name: pair.quoteToken.name ?? null };
  }
  return { symbol: null, name: null };
}

/**
 * Highest-liquidity Solana pool where `tokenCa` is the **base** token (not quote).
 * Dex `marketCap` on that pair refers to the base asset.
 */
export function bestSolanaPairForMint(pairs: DexPair[] | undefined, tokenCa: string): DexPair | undefined {
  if (!pairs?.length) return undefined;
  const ca = tokenCa.trim();
  const sol = pairs.filter((p) => p.chainId === "solana" || !p.chainId);
  const list = sol.length ? sol : pairs;
  const minPoolLiq = config.CALLER_MIN_POOL_LIQUIDITY_USD;
  const basePairs = list
    .filter((p) => p.baseToken?.address === ca && (pickLiquidityUsd(p) ?? 0) >= minPoolLiq)
    .filter((p) => !isPumpStylePair(p));
  if (!basePairs.length) return undefined;
  return basePairs.sort((a, b) => {
    const liqA = pickLiquidityUsd(a) ?? 0;
    const liqB = pickLiquidityUsd(b) ?? 0;
    if (liqB !== liqA) return liqB - liqA;
    return (pickMarketCapUsd(b) ?? 0) - (pickMarketCapUsd(a) ?? 0);
  })[0];
}

function mapPair(ca: string, pair: DexPair | undefined): DexScreenerTokenSnapshot | null {
  if (!pair) return null;
  if (pair.baseToken?.address !== ca) return null;
  const marketCapUsd = pickMarketCapUsd(pair);
  if (marketCapUsd === null) return null;
  const meta = tokenMetaForMint(pair, ca);
  return {
    tokenCa: ca,
    symbol: meta.symbol,
    name: meta.name,
    marketCapUsd,
    priceUsd: pickPriceUsd(pair),
    liquidityUsd: pickLiquidityUsd(pair),
    pairAddress: pair.pairAddress ?? null,
    pairCreatedAt: pair.pairCreatedAt ?? null,
    priceChange: { ...pair.priceChange },
    source: "dexscreener",
  };
}

export function evaluateDexQuality(snapshot: DexScreenerTokenSnapshot): {
  qualityPassed: boolean;
  isHighRisk: boolean;
} {
  const minLiq = config.CALLER_MIN_LIQUIDITY_USD;
  const minAgeMin = config.CALLER_MIN_PAIR_AGE_MINUTES;
  const liq = snapshot.liquidityUsd ?? 0;
  const created = snapshot.pairCreatedAt;
  const ageMin =
    created && created > 0 ? (Date.now() - created) / 60_000 : Number.POSITIVE_INFINITY;
  const qualityPassed = liq >= minLiq && ageMin >= minAgeMin;
  const isHighRisk = liq < minLiq || ageMin < minAgeMin;
  return { qualityPassed, isHighRisk };
}

async function fetchPairsForMint(tokenCa: string): Promise<DexPair[] | undefined> {
  const ca = tokenCa.trim();
  const url = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(ca)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) return undefined;
  const body = (await response.json().catch(() => null)) as { pairs?: DexPair[] } | null;
  return body?.pairs;
}

export async function fetchDexScreenerToken(tokenCa: string): Promise<DexScreenerTokenSnapshot> {
  const ca = tokenCa.trim();
  if (!isValidSolanaMint(ca)) throw new HttpError(400, "Invalid Solana token mint address");

  const pairs = await fetchPairsForMint(ca);
  const pair = bestSolanaPairForMint(pairs, ca);
  const mapped = mapPair(ca, pair);
  if (!mapped) {
    const hasBase = (pairs ?? []).some((p) => p.baseToken?.address === ca);
    if (!hasBase && (pairs ?? []).some((p) => p.quoteToken?.address === ca)) {
      throw new HttpError(
        404,
        "This token only appears as a quote asset on DexScreener — no base-side pool to price it safely",
      );
    }
    throw new HttpError(404, "No market cap on a base-side pool for this token on DexScreener");
  }
  return mapped;
}

const BATCH_CONCURRENCY = 5;

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  async function worker(): Promise<void> {
    while (i < items.length) {
      const idx = i;
      i += 1;
      out[idx] = await fn(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return out;
}

/** One HTTP request per mint (accurate); parallelized. */
export async function fetchDexScreenerTokensBatch(
  tokenCas: string[],
): Promise<Map<string, DexScreenerTokenSnapshot>> {
  const unique = [...new Set(tokenCas.map((c) => c.trim()).filter(isValidSolanaMint))];
  const out = new Map<string, DexScreenerTokenSnapshot>();
  if (!unique.length) return out;

  await mapPool(unique, BATCH_CONCURRENCY, async (ca) => {
    try {
      const snap = await fetchDexScreenerToken(ca);
      out.set(ca, snap);
    } catch {
      // skip — caller leaves row unchanged or handles missing
    }
    return null;
  });

  return out;
}