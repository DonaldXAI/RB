export type DexScreenerMarket = {
  marketCapUsd: number;
  liquidityUsd: number | null;
  pairAddress: string | null;
  dexId: string | null;
  /** Always a spot (today) value — never a call-time entry. */
  observedAtIso: string;
};

export type DexPair = {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { address?: string; symbol?: string; name?: string };
  priceUsd?: string;
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
  /** ms since epoch */
  pairCreatedAt?: number;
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
 * Best-effort SPOT mcap (untracked rescue fallback when the batch lookup failed).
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


export type DexBatchOutcome = { status: "ok"; pair: DexPair | null } | { status: "transport_error" };

/**
 * no-birdeye: batch lookup (up to 30 mints per request) — GET /tokens/v1/solana/{mint,mint,...}.
 * Returns the best pair per mint (same selection rule as selectDexScreenerPair: base = mint, has MC,
 * highest liquidity). Free API, ~300 req/min; one request covers 30 tokens.
 */
export async function fetchDexScreenerPairsBatch(tokenCas: string[]): Promise<Map<string, DexBatchOutcome>> {
  const out = new Map<string, DexBatchOutcome>();
  const unique = [...new Set(tokenCas.map((c) => c.trim()).filter(Boolean))];
  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30);
    const url = "https://api.dexscreener.com/tokens/v1/solana/" + chunk.map(encodeURIComponent).join(",");
    let pairs: DexPair[] | null = null;
    for (let attempt = 0; attempt < 3 && pairs === null; attempt += 1) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(15_000),
          headers: { Accept: "application/json" },
        });
        if (response.ok) {
          const body = (await response.json()) as DexPair[] | { pairs?: DexPair[] | null } | null;
          pairs = Array.isArray(body) ? body : (body?.pairs ?? []);
        } else if (response.status === 429 || response.status >= 500) {
          await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
        } else {
          break;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1)));
      }
    }
    if (pairs === null) {
      for (const ca of chunk) out.set(ca, { status: "transport_error" });
      continue;
    }
    for (const ca of chunk) {
      out.set(ca, { status: "ok", pair: selectDexScreenerPair(ca, pairs) });
    }
  }
  return out;
}

export function dexPairMarketCapUsd(pair: DexPair): number | null {
  return pairMarketCap(pair);
}

export function dexPairLiquidityUsd(pair: DexPair): number | null {
  const liq = pairLiquidity(pair);
  return liq > 0 ? liq : null;
}

export function dexPairPriceUsd(pair: DexPair): number | null {
  const p = Number(pair.priceUsd);
  return Number.isFinite(p) && p > 0 ? p : null;
}
