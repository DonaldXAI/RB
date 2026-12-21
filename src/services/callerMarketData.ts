/**
 * no-birdeye: live (current) market snapshot per token for caller pricing.
 *   1. DexScreener batch (/tokens/v1/solana, 30 mints/request): best Solana pair where the mint is the base token.
 *   2. Jupiter Price API v3 (backup) when DexScreener has no pair.
 * Market cap = USD price x on-chain supply from Helius (same basis as the GeckoTerminal chart entry/peak);
 * falls back to DexScreener's own marketCap/fdv when the supply lookup failed.
 * Replaces services/birdeye.ts (Birdeye token market-data). Background jobs only — never on public page loads.
 */
import { config, HttpError } from "../config.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";
import {
  dexPairLiquidityUsd,
  dexPairMarketCapUsd,
  dexPairPriceUsd,
  fetchDexScreenerPairsBatch,
} from "./dexscreenerMc.js";
import { fetchJupiterPricesBatch } from "./jupiterPrice.js";
import { fetchMintInfos, type MintInfoOutcome } from "./heliusMint.js";
import { fetchTokenSpotFromGecko } from "./geckoTerminal.js";

export type CallerMarketSource = "dexscreener" | "jupiter" | "geckoterminal";

export type CallerTokenSnapshot = {
  tokenCa: string;
  symbol: string | null;
  name: string | null;
  marketCapUsd: number;
  priceUsd: number | null;
  liquidityUsd: number | null;
  pairAddress: string | null;
  /** unix seconds */
  pairCreatedAt: number | null;
  source: CallerMarketSource;
  /** On-chain UI supply from Helius (null when the lookup failed). */
  supply: number | null;
  mintAuthorityRevoked: boolean | null;
  freezeAuthorityRevoked: boolean | null;
};

export type CallerMarketFetchOutcome =
  | { status: "ok"; snapshot: CallerTokenSnapshot }
  | { status: "transport_error" }
  | { status: "unavailable" };

function mcFromPrice(price: number | null, mint: MintInfoOutcome | undefined): number | null {
  if (!(price && price > 0) || mint?.status !== "ok") return null;
  const mc = price * mint.info.supply;
  return Number.isFinite(mc) && mc > 0 ? mc : null;
}

export async function fetchCallerMarketBatchWithOutcomes(
  tokenCas: string[],
): Promise<Map<string, CallerMarketFetchOutcome>> {
  const unique = [...new Set(tokenCas.map((c) => c.trim()).filter(isValidSolanaMint))];
  const out = new Map<string, CallerMarketFetchOutcome>();
  if (!unique.length) return out;

  const [mintInfos, dex] = await Promise.all([fetchMintInfos(unique), fetchDexScreenerPairsBatch(unique)]);

  const needJupiter: string[] = [];
  for (const ca of unique) {
    const d = dex.get(ca);
    const mint = mintInfos.get(ca);
    if (d?.status === "ok" && d.pair) {
      const price = dexPairPriceUsd(d.pair);
      const mc = mcFromPrice(price, mint) ?? dexPairMarketCapUsd(d.pair);
      if (mc && mc > 0) {
        out.set(ca, {
          status: "ok",
          snapshot: {
            tokenCa: ca,
            symbol: d.pair.baseToken?.symbol?.trim() || null,
            name: d.pair.baseToken?.name?.trim() || null,
            marketCapUsd: mc,
            priceUsd: price,
            liquidityUsd: dexPairLiquidityUsd(d.pair),
            pairAddress: d.pair.pairAddress ?? null,
            pairCreatedAt:
              typeof d.pair.pairCreatedAt === "number" && d.pair.pairCreatedAt > 0
                ? Math.floor(d.pair.pairCreatedAt / 1000)
                : null,
            source: "dexscreener",
            supply: mint?.status === "ok" ? mint.info.supply : null,
            mintAuthorityRevoked: mint?.status === "ok" ? mint.info.mintAuthorityRevoked : null,
            freezeAuthorityRevoked: mint?.status === "ok" ? mint.info.freezeAuthorityRevoked : null,
          },
        });
        continue;
      }
    }
    if (d?.status === "transport_error") {
      /** DexScreener down: try Jupiter, but report transport_error (keep stored values) if that fails too. */
      needJupiter.push(ca);
      continue;
    }
    needJupiter.push(ca);
  }

  if (needJupiter.length) {
    const jup = await fetchJupiterPricesBatch(needJupiter);
    for (const ca of needJupiter) {
      const dexDown = dex.get(ca)?.status === "transport_error";
      const mint = mintInfos.get(ca);
      const row = jup?.get(ca);
      const mc = row ? mcFromPrice(row.usdPrice, mint) : null;
      if (row && mc) {
        out.set(ca, {
          status: "ok",
          snapshot: {
            tokenCa: ca,
            symbol: null,
            name: null,
            marketCapUsd: mc,
            priceUsd: row.usdPrice,
            liquidityUsd: row.liquidityUsd,
            pairAddress: null,
            pairCreatedAt: null,
            source: "jupiter",
            supply: mint?.status === "ok" ? mint.info.supply : null,
            mintAuthorityRevoked: mint?.status === "ok" ? mint.info.mintAuthorityRevoked : null,
            freezeAuthorityRevoked: mint?.status === "ok" ? mint.info.freezeAuthorityRevoked : null,
          },
        });
        continue;
      }
      /**
       * Dex + Jupiter have no usable MC (dead / delisted tokens). GeckoTerminal pool price × supply
       * still gives a current MC so tracked rows do not freeze at 0 or a stale launch MC.
       */
      const gecko = await fetchTokenSpotFromGecko(ca);
      if (gecko.status === "error") {
        out.set(ca, { status: "transport_error" });
        continue;
      }
      if (gecko.status === "ok") {
        const geckoMc = mcFromPrice(gecko.spot.priceUsd, mint);
        if (geckoMc) {
          out.set(ca, {
            status: "ok",
            snapshot: {
              tokenCa: ca,
              symbol: null,
              name: null,
              marketCapUsd: geckoMc,
              priceUsd: gecko.spot.priceUsd,
              liquidityUsd: gecko.spot.reserveUsd > 0 ? gecko.spot.reserveUsd : 0,
              pairAddress: gecko.spot.poolAddress,
              pairCreatedAt: null,
              source: "geckoterminal",
              supply: mint?.status === "ok" ? mint.info.supply : null,
              mintAuthorityRevoked: mint?.status === "ok" ? mint.info.mintAuthorityRevoked : null,
              freezeAuthorityRevoked: mint?.status === "ok" ? mint.info.freezeAuthorityRevoked : null,
            },
          });
          continue;
        }
      }
      /** Jupiter priced it but Helius supply failed, or Dex/Jupiter transport failed: keep stored values. */
      if ((row && mint?.status === "transport_error") || dexDown || jup === null) {
        out.set(ca, { status: "transport_error" });
      } else {
        out.set(ca, { status: "unavailable" });
      }
    }
  }
  return out;
}

export async function fetchCallerMarketSnapshot(tokenCa: string): Promise<CallerTokenSnapshot> {
  const ca = tokenCa.trim();
  if (!isValidSolanaMint(ca)) throw new HttpError(400, "Invalid Solana token mint address");
  const outcome = (await fetchCallerMarketBatchWithOutcomes([ca])).get(ca);
  if (outcome?.status === "ok") return outcome.snapshot;
  if (outcome?.status === "transport_error") {
    throw new HttpError(503, "Market data temporarily unavailable (DexScreener / Jupiter / Helius)");
  }
  throw new HttpError(404, "No market cap for this token (no DexScreener pair or Jupiter price)");
}

export async function fetchCallerMarketBatch(tokenCas: string[]): Promise<Map<string, CallerTokenSnapshot>> {
  const outcomes = await fetchCallerMarketBatchWithOutcomes(tokenCas);
  const out = new Map<string, CallerTokenSnapshot>();
  for (const [ca, o] of outcomes) if (o.status === "ok") out.set(ca, o.snapshot);
  return out;
}

/** Unchanged rule from the Birdeye version: liquidity + pair age gate quality / high-risk chips. */
export function evaluateCallerMarketQuality(snapshot: CallerTokenSnapshot): {
  qualityPassed: boolean;
  isHighRisk: boolean;
} {
  const minLiqRank = config.CALLER_MIN_POOL_LIQUIDITY_USD;
  const minLiqIngest = config.CALLER_MIN_LIQUIDITY_USD;
  const minAgeMin = config.CALLER_MIN_PAIR_AGE_MINUTES;
  const liq = snapshot.liquidityUsd;
  const liqForRank = typeof liq === "number" ? liq : null;
  const created = snapshot.pairCreatedAt;
  const ageMin =
    created && created > 0 ? (Date.now() - created * 1000) / 60_000 : Number.POSITIVE_INFINITY;
  const ageOk = ageMin >= minAgeMin;
  const qualityPassed = liqForRank !== null && liqForRank >= minLiqRank && ageOk;
  const isHighRisk = liqForRank === null || liqForRank < minLiqIngest || !ageOk;
  return { qualityPassed, isHighRisk };
}
