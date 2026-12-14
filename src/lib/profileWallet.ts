import { assertWalletAddress, HttpError, supabase, throwDb } from "../config.js";
import { assertProfileOwnsExclusiveWallet } from "../services/eligibilityXRecheck.js";

export async function linkProfileWallet(userId: string, rawWallet: string): Promise<string> {
  const wallet = assertWalletAddress(rawWallet);
  await assertProfileOwnsExclusiveWallet(userId, wallet);

  const updated = await supabase
    .from("profiles")
    .update({ wallet_address: wallet })
    .eq("id", userId)
    .select("id, wallet_address")
    .maybeSingle();
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("profiles_wallet_uidx") || msg.includes("duplicate")) {
      throw new HttpError(409, "This Solana wallet is already linked to another RaidHive account.");
    }
    throwDb(updated.error, "link wallet");
  }
  if (!updated.data) throw new HttpError(404, "Profile not found");
  return wallet;
}