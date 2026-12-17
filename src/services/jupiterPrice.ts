const PRICE_TTL_MS = 60_000;

type PriceCacheEntry = { usdPrice: number; decimals: number; expiresAt: number };

const cache = new Map<string, PriceCacheEntry>();

type JupiterV3Price = {
  usdPrice?: number;
  decimals?: number;
};

export async function fetchRhiveUsdPrice(mint: string): Promise<{ usdPrice: number; decimals: number } | null> {
  const key = mint;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { usdPrice: cached.usdPrice, decimals: cached.decimals };
  }

  const url = new URL("https://lite-api.jup.ag/price/v3");
  url.searchParams.set("ids", mint);

  let response: Response;
  try {
    response = await fetch(url, { headers: { accept: "application/json" } });
  } catch (error) {
    console.error("[jupiter] price fetch failed", error);
    return null;
  }

  if (!response.ok) {
    console.error("[jupiter] price http", response.status);
    return null;
  }

  let body: Record<string, JupiterV3Price>;
  try {
    body = (await response.json()) as Record<string, JupiterV3Price>;
  } catch {
    return null;
  }

  const row = body[mint];
  const usdPrice = row?.usdPrice;
  if (usdPrice === undefined || !Number.isFinite(usdPrice) || usdPrice <= 0) {
    return null;
  }
  const decimals = Number.isInteger(row?.decimals) ? (row!.decimals as number) : 6;
  cache.set(key, { usdPrice, decimals, expiresAt: Date.now() + PRICE_TTL_MS });
  return { usdPrice, decimals };
}

export type JupiterTokenPrice = { usdPrice: number; decimals: number | null; liquidityUsd: number | null };

/**
 * no-birdeye: current-price BACKUP for caller pricing when DexScreener has no pair (free lite API, up to 50 ids).
 * Returns a map of mints that Jupiter priced; mints it does not know are simply absent.
 * Returns null on transport failure (caller keeps the previous stored values).
 */
export async function fetchJupiterPricesBatch(mints: string[]): Promise<Map<string, JupiterTokenPrice> | null> {
  const unique = [...new Set(mints.map((m) => m.trim()).filter(Boolean))];
  const out = new Map<string, JupiterTokenPrice>();
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const url = new URL("https://lite-api.jup.ag/price/v3");
    url.searchParams.set("ids", chunk.join(","));
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as Record<string, (JupiterV3Price & { liquidity?: number }) | null>;
      for (const mint of chunk) {
        const row = body[mint];
        const usdPrice = row?.usdPrice;
        if (typeof usdPrice !== "number" || !Number.isFinite(usdPrice) || usdPrice <= 0) continue;
        const liq = row?.liquidity;
        out.set(mint, {
          usdPrice,
          decimals: Number.isInteger(row?.decimals) ? (row!.decimals as number) : null,
          liquidityUsd: typeof liq === "number" && Number.isFinite(liq) && liq > 0 ? liq : null,
        });
      }
    } catch {
      return null;
    }
  }
  return out;
}
