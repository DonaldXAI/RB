import { PublicKey } from "@solana/web3.js";
import { asUsdc, config, HttpError, solanaConnection } from "../config.js";
import { fetchRhiveUsdPrice } from "./jupiterPrice.js";
import {
  publicRhivePerks,
  type RhiveTier,
  tierFromUsdValue,
} from "../lib/rhiveTier.js";

export type RhiveTierSnapshot = {
  enabled: boolean;
  wallet: string;
  mint: string | null;
  tier: RhiveTier;
  tokenBalance: number;
  usdValue: number;
  usdPrice: number | null;
  perks: ReturnType<typeof publicRhivePerks>;
  checkedAt: string;
  priceSource: "jupiter" | "unavailable";
};

const BALANCE_TTL_MS = 5 * 60 * 1000;
const balanceCache = new Map<string, { snapshot: RhiveTierSnapshot; expiresAt: number }>();

function starterSnapshot(wallet: string, _reason: "disabled" | "no_mint" | "no_price"): RhiveTierSnapshot {
  const tier: RhiveTier = "starter";
  return {
    enabled: config.rhiveTiersEnabled,
    wallet,
    mint: config.RHIVE_MINT_ADDRESS ?? null,
    tier,
    tokenBalance: 0,
    usdValue: 0,
    usdPrice: null,
    perks: publicRhivePerks(tier),
    checkedAt: new Date().toISOString(),
    priceSource: "unavailable",
  };
}

async function readSplTokenBalanceUi(wallet: string, mint: string): Promise<number> {
  const owner = new PublicKey(wallet);
  const mintKey = new PublicKey(mint);
  const accounts = await solanaConnection.getParsedTokenAccountsByOwner(owner, { mint: mintKey });
  let total = 0;
  for (const { account } of accounts.value) {
    const parsed = account.data.parsed;
    if (parsed?.type !== "account") continue;
    const info = parsed.info as { tokenAmount?: { uiAmount?: number | null } };
    const ui = info.tokenAmount?.uiAmount;
    if (typeof ui === "number" && Number.isFinite(ui)) total += ui;
  }
  return total;
}

export async function resolveRhiveTierForWallet(
  wallet: string,
  options?: { skipCache?: boolean },
): Promise<RhiveTierSnapshot> {
  const normalized = wallet.trim();
  if (normalized.length < 32) throw new HttpError(400, "Invalid Solana wallet");

  if (!config.RHIVE_MINT_ADDRESS) {
    return starterSnapshot(normalized, "no_mint");
  }

  if (!options?.skipCache) {
    const cached = balanceCache.get(normalized);
    if (cached && cached.expiresAt > Date.now()) return cached.snapshot;
  }

  const mint = config.RHIVE_MINT_ADDRESS;
  const [balance, priceRow] = await Promise.all([
    readSplTokenBalanceUi(normalized, mint),
    fetchRhiveUsdPrice(mint),
  ]);

  if (!priceRow) {
    const snap = starterSnapshot(normalized, "no_price");
    snap.tokenBalance = asUsdc(balance);
    balanceCache.set(normalized, { snapshot: snap, expiresAt: Date.now() + BALANCE_TTL_MS });
    return snap;
  }

  const usdValue = asUsdc(balance * priceRow.usdPrice);
  const tier = tierFromUsdValue(usdValue, {
    silverUsd: config.RHIVE_SILVER_USD,
    goldUsd: config.RHIVE_GOLD_USD,
  });

  const snapshot: RhiveTierSnapshot = {
    enabled: true,
    wallet: normalized,
    mint,
    tier,
    tokenBalance: asUsdc(balance),
    usdValue,
    usdPrice: priceRow.usdPrice,
    perks: publicRhivePerks(tier),
    checkedAt: new Date().toISOString(),
    priceSource: "jupiter",
  };
  balanceCache.set(normalized, { snapshot, expiresAt: Date.now() + BALANCE_TTL_MS });
  return snapshot;
}