export type DexScreenerMarket = {
  marketCapUsd: number;
  liquidityUsd: number | null;
  pairAddress: string | null;
  dexId: string | null;
  /** Always a spot (today) value — never a call-time entry. */
  observedAtIso: string;
};

type DexPair = {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { address?: string };
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
};

export async function dexScreenerHasPair(tokenCa: string): Promise<boolean> {
  const mc = await fetchDexScreenerMarketCapUsd(tokenCa);
  return mc !== null && mc.marketCapUsd > 0;
}

function pairMarketCap(pair: DexPair): number | null {
  const raw = pair.marketCap ?? pair.fdv;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

function pairLiquidity(pair: DexPair): number {
  const liq = pair.liquidity?.usd;
  return typeof liq === "number" && Number.isFinite(liq) && liq > 0 ? liq : 0;
}

/**
 * Pick the best Solana pair for a mint: token must be the pair's base token, pair must report a
 * market cap, highest USD liquidity wins. (DexScreener's pairs[0] is not guaranteed to be either —
 * e.g. TRANSLAN pairs[0] is a meteora pair with no marketCap while the meteoradbc pair has one.)
 */
export function selectDexScreenerPair(tokenCa: string, pairs: DexPair[] | undefined): DexPair | null {
  const ca = tokenCa.trim();
  const candidates = (pairs ?? []).filter(
    (p) =>
      (p.chainId ?? "").toLowerCase() === "solana" &&
      (p.baseToken?.address ?? "").trim() === ca &&
      pairMarketCap(p) !== null,
  );
  if (!candidates.length) return null;
  candidates.sort((a, b) => pairLiquidity(b) - pairLiquidity(a));
  return candidates[0]!;
}

/**
 * Best-effort SPOT mcap when Birdeye has no snapshot (untracked rescue only).
 * This is today's value: callers must not store it as the call-time entry used in stats.
 */
export async function fetchDexScreenerMarketCapUsd(
  tokenCa: string,
): Promise<DexScreenerMarket | null> {
  const ca = tokenCa.trim();
  if (!ca) return null;
  const url = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(ca)}`;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(12_000),
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { pairs?: DexPair[] | null };
    const pair = selectDexScreenerPair(ca, body.pairs ?? undefined);
    if (!pair) return null;
    const mc = pairMarketCap(pair);
    if (mc === null) return null;
    /** fixed9: belt-and-braces — the chosen pair must be for THIS mint (base side). */
    if ((pair.baseToken?.address ?? "").trim() !== ca) return null;
    const liq = pairLiquidity(pair);
    return {
      marketCapUsd: mc,
      liquidityUsd: liq > 0 ? liq : null,
      pairAddress: pair.pairAddress ?? null,
      dexId: pair.dexId ?? null,
      observedAtIso: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}
