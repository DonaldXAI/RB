export async function dexScreenerHasPair(tokenCa: string): Promise<boolean> {
  const mc = await fetchDexScreenerMarketCapUsd(tokenCa);
  return mc !== null && mc.marketCapUsd > 0;
}

/** Best-effort spot mcap when Birdeye has no snapshot (untracked rescue only). */
export async function fetchDexScreenerMarketCapUsd(
  tokenCa: string,
): Promise<{ marketCapUsd: number; liquidityUsd: number | null } | null> {
  const ca = tokenCa.trim();
  if (!ca) return null;
  const url = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(ca)}`;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(12_000),
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      pairs?: Array<{
        marketCap?: number;
        fdv?: number;
        liquidity?: { usd?: number };
      }>;
    };
    const pair = body.pairs?.[0];
    if (!pair) return null;
    const raw = pair.marketCap ?? pair.fdv;
    if (!(typeof raw === "number" && raw > 0)) return null;
    const liq = pair.liquidity?.usd;
    return {
      marketCapUsd: raw,
      liquidityUsd: typeof liq === "number" && liq > 0 ? liq : null,
    };
  } catch {
    return null;
  }
}