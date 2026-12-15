import { HttpError, config } from "../config.js";

export type DexScreenerTokenSnapshot = {
  tokenCa: string;
  symbol: string | null;
  name: string | null;
  marketCapUsd: number;
  liquidityUsd: number | null;
  pairAddress: string | null;
  pairCreatedAt: number | null;
  source: "dexscreener";
};

type DexPair = {
  chainId?: string;
  pairAddress?: string;
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
  pairCreatedAt?: number;
  baseToken?: { address?: string; symbol?: string; name?: string };
};

const BASE58_CA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaMint(ca: string): boolean {
  return BASE58_CA.test(ca.trim());
}

function pickMarketCapUsd(pair: DexPair | undefined): number | null {
  if (!pair) return null;
  const mc = pair.marketCap ?? pair.fdv;
  if (typeof mc === "number" && Number.isFinite(mc) && mc > 0) return mc;
  return null;
}

function pickLiquidityUsd(pair: DexPair | undefined): number | null {
  const v = pair?.liquidity?.usd;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  return null;
}

function bestSolanaPair(pairs: DexPair[] | undefined, tokenCa: string): DexPair | undefined {
  if (!pairs?.length) return undefined;
  const sol = pairs.filter((p) => p.chainId === "solana" || !p.chainId);
  const list = sol.length ? sol : pairs;
  const exact = list.filter((p) => p.baseToken?.address === tokenCa);
  const pool = exact.length ? exact : list;
  return pool.sort((a, b) => (pickLiquidityUsd(b) ?? 0) - (pickLiquidityUsd(a) ?? 0))[0];
}

function mapPair(ca: string, pair: DexPair | undefined): DexScreenerTokenSnapshot | null {
  const marketCapUsd = pickMarketCapUsd(pair);
  if (marketCapUsd === null) return null;
  return {
    tokenCa: ca,
    symbol: pair?.baseToken?.symbol ?? null,
    name: pair?.baseToken?.name ?? null,
    marketCapUsd,
    liquidityUsd: pickLiquidityUsd(pair),
    pairAddress: pair?.pairAddress ?? null,
    pairCreatedAt: pair?.pairCreatedAt ?? null,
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

export async function fetchDexScreenerToken(tokenCa: string): Promise<DexScreenerTokenSnapshot> {
  const ca = tokenCa.trim();
  if (!isValidSolanaMint(ca)) throw new HttpError(400, "Invalid Solana token mint address");

  const url = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(ca)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new HttpError(502, `DexScreener unavailable (HTTP ${response.status})`);

  const body = (await response.json().catch(() => null)) as { pairs?: DexPair[] } | null;
  const pair = bestSolanaPair(body?.pairs, ca);
  const mapped = mapPair(ca, pair);
  if (!mapped) throw new HttpError(404, "No market cap data for this token on DexScreener");
  return mapped;
}

export async function fetchDexScreenerTokensBatch(
  tokenCas: string[],
): Promise<Map<string, DexScreenerTokenSnapshot>> {
  const unique = [...new Set(tokenCas.map((c) => c.trim()).filter(isValidSolanaMint))];
  const out = new Map<string, DexScreenerTokenSnapshot>();
  if (!unique.length) return out;

  const chunkSize = 25;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const url = `https://api.dexscreener.com/latest/dex/tokens/${chunk.map(encodeURIComponent).join(",")}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) continue;
    const body = (await response.json().catch(() => null)) as { pairs?: DexPair[] } | null;
    const pairs = body?.pairs ?? [];
    for (const ca of chunk) {
      const pair = bestSolanaPair(pairs, ca);
      const mapped = mapPair(ca, pair);
      if (mapped) out.set(ca, mapped);
    }
  }
  return out;
}