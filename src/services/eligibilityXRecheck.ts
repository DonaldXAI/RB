import { HttpError, supabase, throwDb } from "../config.js";
import type { EligibilityXRecheckInput } from "../lib/eligibilityPolicy.js";
import { walletValid } from "./eligibilityWalletComplete.js";
import { resolveRhiveTierForWallet } from "./rhiveBalance.js";
import { persistRhiveTierSnapshot } from "./rhiveProfile.js";

/** One wallet ↔ one RaidHive account (DB unique index + explicit guard). */
export async function assertProfileOwnsExclusiveWallet(userId: string, wallet: string): Promise<void> {
  const normalized = wallet.trim();
  const conflict = await supabase
    .from("profiles")
    .select("id")
    .eq("wallet_address", normalized)
    .neq("id", userId)
    .maybeSingle();
  if (conflict.error) throwDb(conflict.error, "check wallet exclusivity");
  if (conflict.data) {
    throw new HttpError(
      409,
      "This Solana wallet is already linked to another RaidHive account. $RHIVE re-check benefits apply per account and wallet.",
    );
  }
}

export type EligibilityRhiveBalanceSnapshot = {
  input: EligibilityXRecheckInput;
  checkedAt: string | null;
  wallet: string | null;
};

/**
 * Live on-chain $RHIVE USD for X re-check timing (never auto-verifies).
 * Requires a valid wallet on the profile; skips cache when `fresh` is true.
 */
export async function rhiveBalanceForEligibilityRecheck(
  userId: string,
  wallet: string | null | undefined,
  options?: { fresh?: boolean },
): Promise<EligibilityRhiveBalanceSnapshot> {
  if (!walletValid(wallet)) {
    return {
      input: { rhiveUsdValue: 0, walletLinkedForRhive: false },
      checkedAt: null,
      wallet: null,
    };
  }

  const normalized = wallet!.trim();
  await assertProfileOwnsExclusiveWallet(userId, normalized);

  const snapshot = await resolveRhiveTierForWallet(normalized, {
    skipCache: options?.fresh === true,
  });
  await persistRhiveTierSnapshot(userId, snapshot);

  return {
    input: {
      rhiveUsdValue: snapshot.usdValue,
      walletLinkedForRhive: true,
    },
    checkedAt: snapshot.checkedAt,
    wallet: normalized,
  };
}