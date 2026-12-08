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