import { config, HttpError, supabase, throwDb } from "../config.js";
import { resolveRhiveTierForWallet } from "../services/rhiveBalance.js";

export async function callerAlphaProForProfile(profileId: string): Promise<{
  alphaPro: boolean;
  tokenBalance: number;
  wallet: string | null;
}> {
  const row = await supabase.from("profiles").select("wallet_address").eq("id", profileId).maybeSingle();
  if (row.error) throwDb(row.error, "profile wallet for callers alpha");
  const wallet = (row.data?.wallet_address as string | undefined)?.trim() ?? null;
  if (!wallet) return { alphaPro: false, tokenBalance: 0, wallet: null };
  const snap = await resolveRhiveTierForWallet(wallet, { skipCache: false });
  return {
    alphaPro: snap.tokenBalance >= config.RHIVE_CALLER_ALPHA_MIN_TOKENS,
    tokenBalance: snap.tokenBalance,
    wallet,
  };
}

export async function requireProfileWallet(profileId: string): Promise<string> {
  const row = await supabase.from("profiles").select("wallet_address, x_username").eq("id", profileId).maybeSingle();
  if (row.error) throwDb(row.error, "profile for callers");
  if (!row.data) throw new HttpError(404, "Profile not found");
  const wallet = (row.data.wallet_address as string | undefined)?.trim();
  if (!wallet || wallet.length < 32) {
    throw new HttpError(400, "Link a Solana wallet on your profile before using Callers");
  }
  return wallet;
}

export function normalizeXUsername(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  return raw.trim().replace(/^@/, "").toLowerCase();
}