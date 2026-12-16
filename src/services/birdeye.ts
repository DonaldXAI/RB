import { config, HttpError } from "../config.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";

const BIRDEYE_BASE = "https://public-api.birdeye.so";

export type BirdeyeTokenSnapshot = {
  tokenCa: string;
  symbol: string | null;
  name: string | null;
  marketCapUsd: number;
  priceUsd: number | null;
  liquidityUsd: number | null;
  pairAddress: string | null;
  pairCreatedAt: number | null;
  source: "birdeye";
};

export function assertBirdeyeConfigured(): void {
  if (!config.BIRDEYE_API_KEY?.trim()) {
    throw new HttpError(503, "BIRDEYE_API_KEY is not configured — required for caller pricing");
  }
}

type BirdeyeJson<T> = { success?: boolean; data?: T; message?: string };

async function birdeyeGet<T>(path: string, query: Record<string, string | number | boolean>): Promise<T | null> {
  assertBirdeyeConfigured();
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    qs.set(k, String(v));
  }
  const url = `${BIRDEYE_BASE}${path}?${qs}`;
  try {
    const response = await fetch(url, {
      headers: {
        "X-API-KEY": config.BIRDEYE_API_KEY!,
        "x-chain": "solana",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as BirdeyeJson<T>;
    if (body.success === false) return null;
    return body.data ?? null;
  } catch {
    return null;
  }
}

type MarketData = {
  address?: string;
  price?: number;
  liquidity?: number;
  market_cap?: number;
};

type MetaData = {
  address?: string;
  symbol?: string;
  name?: string;
};

type CreationInfo = {
  createdUnixTime?: number;
  created_unix_time?: number;
};

async function fetchTokenCreatedUnix(tokenCa: string): Promise<number | null> {
  const data = await birdeyeGet<CreationInfo>("/defi/token_creation_info", { address: tokenCa });
  if (!data) return null;
  const ts = data.createdUnixTime ?? data.created_unix_time;
  return typeof ts === "number" && ts > 0 ? ts : null;
}

export async function fetchBirdeyeToken(tokenCa: string): Promise<BirdeyeTokenSnapshot> {
  const ca = tokenCa.trim();
  if (!isValidSolanaMint(ca)) throw new HttpError(400, "Invalid Solana token mint address");

  const [market, meta, createdUnix] = await Promise.all([
    birdeyeGet<MarketData>("/defi/v3/token/market-data", { address: ca, ui_amount_mode: "scaled" }),
    birdeyeGet<MetaData>("/defi/v3/token/meta-data/single", { address: ca }),
    fetchTokenCreatedUnix(ca),
  ]);

  const marketCapUsd = market?.market_cap;
  if (!(typeof marketCapUsd === "number" && marketCapUsd > 0)) {
    throw new HttpError(404, "No market cap for this token on Birdeye");
  }

  const liquidityUsd =
    typeof market?.liquidity === "number" && market.liquidity > 0 ? market.liquidity : null;
  const minTrackLiq = config.CALLER_MIN_POOL_LIQUIDITY_USD;
  if ((liquidityUsd ?? 0) < minTrackLiq) {
    throw new HttpError(404, "Token liquidity below minimum for caller tracking");
  }

  return {
    tokenCa: ca,
    symbol: meta?.symbol ?? null,
    name: meta?.name ?? null,
    marketCapUsd,
    priceUsd: typeof market?.price === "number" && market.price > 0 ? market.price : null,
    liquidityUsd,
    pairAddress: null,
    pairCreatedAt: createdUnix,
    source: "birdeye",
  };
}

const BATCH_CONCURRENCY = 4;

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

export async function fetchBirdeyeTokensBatch(
  tokenCas: string[],
): Promise<Map<string, BirdeyeTokenSnapshot>> {
  const unique = [...new Set(tokenCas.map((c) => c.trim()).filter(isValidSolanaMint))];
  const out = new Map<string, BirdeyeTokenSnapshot>();
  if (!unique.length) return out;

  await mapPool(unique, BATCH_CONCURRENCY, async (ca) => {
    try {
      const snap = await fetchBirdeyeToken(ca);
      out.set(ca, snap);
    } catch {
      // missing — reconcile marks untracked
    }
    return null;
  });

  return out;
}

export function evaluateCallerMarketQuality(snapshot: BirdeyeTokenSnapshot): {
  qualityPassed: boolean;
  isHighRisk: boolean;
} {
  const minLiqRank = config.CALLER_MIN_POOL_LIQUIDITY_USD;
  const minLiqIngest = config.CALLER_MIN_LIQUIDITY_USD;
  const minAgeMin = config.CALLER_MIN_PAIR_AGE_MINUTES;
  const liq = snapshot.liquidityUsd ?? 0;
  const created = snapshot.pairCreatedAt;
  const ageMin =
    created && created > 0 ? (Date.now() - created * 1000) / 60_000 : Number.POSITIVE_INFINITY;
  const ageOk = ageMin >= minAgeMin;
  /** Counts toward leaderboard / win stats (same floor as Birdeye tracking). */
  const qualityPassed = liq >= minLiqRank && ageOk;
  /** Shown as caution; stricter ingest bar without hiding priced calls from rank. */
  const isHighRisk = liq < minLiqIngest || !ageOk;
  return { qualityPassed, isHighRisk };
}