import { assertWalletAddress, asUsdc, HttpError, supabase, throwDb } from "../config.js";
import {
  isAwaitingWalletOnly,
  mergeWalletChecklistPassed,
} from "../lib/eligibilityPolicy.js";
export function walletValid(address: string | null | undefined): boolean {
  if (!address?.trim()) return false;
  try {
    assertWalletAddress(address);
    return true;
  } catch {
    return false;
  }
}

export async function completeEligibilityAfterWallet(userId: string): Promise<{
  alreadyVerified: boolean;
  profile: Record<string, unknown>;
  checklist: ReturnType<typeof mergeWalletChecklistPassed>;
  badgeMultiplier: number;
}> {
  const loaded = await supabase
    .from("profiles")
    .select(
      "id, wallet_address, x_badge_type, verification_status, is_crypto_verified, ai_verification_notes, badge_multiplier",
    )
    .eq("id", userId)
    .maybeSingle();
  if (loaded.error) throwDb(loaded.error, "load profile for wallet eligibility");
  if (!loaded.data) throw new HttpError(404, "Profile not found");

  const row = loaded.data;
  const notes = (row.ai_verification_notes ?? {}) as Record<string, unknown>;

  if (row.is_crypto_verified === true && row.verification_status === "verified") {
    const checklist = mergeWalletChecklistPassed(
      notes.eligibilityChecklist as Parameters<typeof mergeWalletChecklistPassed>[0],
    );
    return {
      alreadyVerified: true,
      profile: row,
      checklist,
      badgeMultiplier: asUsdc(row.badge_multiplier ?? 1),
    };
  }

  if (!isAwaitingWalletOnly(notes)) {
    throw new HttpError(
      409,
      "X eligibility is not complete yet. Run Check eligibility when available, or wait for the next check window.",
    );
  }

  if (!walletValid(row.wallet_address as string | null)) {
    throw new HttpError(400, "Save a valid Solana payout wallet on your profile first");
  }

  const checklist = mergeWalletChecklistPassed(
    notes.eligibilityChecklist as Parameters<typeof mergeWalletChecklistPassed>[0],
  );
  const finishedAt = new Date().toISOString();
  const mergedNotes: Record<string, unknown> = {
    ...notes,
    eligibilityStatus: "passed",
    eligibilityChecklist: checklist,
    walletCompletedAt: finishedAt,
    eligibility: {
      ...(typeof notes.eligibility === "object" && notes.eligibility ? (notes.eligibility as object) : {}),
      passed: true,
      walletCompletedAt: finishedAt,
    },
  };

  const saved = await supabase
    .from("profiles")
    .update({
      verification_status: "verified",
      is_crypto_verified: true,
      ai_verification_notes: mergedNotes,
    })
    .eq("id", userId)
    .select(
      "verification_status, is_crypto_verified, x_badge_type, badge_multiplier, ai_verification_notes",
    )
    .single();
  if (saved.error) throwDb(saved.error, "complete eligibility wallet");

  return {
    alreadyVerified: false,
    profile: saved.data,
    checklist,
    badgeMultiplier: asUsdc(saved.data.badge_multiplier ?? 1),
  };
}