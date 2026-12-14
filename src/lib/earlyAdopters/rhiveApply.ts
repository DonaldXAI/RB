import { config, HttpError, supabase, throwDb } from "../../config.js";
import { assessWalletForEarlyAdopters } from "../../services/earlyAdoptersWallet.js";
import { rhiveBalanceForEligibilityRecheck } from "../../services/eligibilityXRecheck.js";

export type EarlyAdopterRhiveApplySnapshot = {
  rhiveTiersEnabled: boolean;
  minRhiveUsd: number;
  priorityReviewUsd: number;
  walletLinked: boolean;
  walletActivityOk: boolean;
  walletMessage: string;
  rhiveUsdValue: number;
  rhiveBalanceCheckedAt: string | null;
  meetsRhiveMinimum: boolean;
  rhiveShortfallUsd: number;
  rhivePriorityReview: boolean;
};

export async function loadEarlyAdopterRhiveApplySnapshot(userId: string): Promise<EarlyAdopterRhiveApplySnapshot> {
  const walletRow = await supabase.from("profiles").select("wallet_address").eq("id", userId).maybeSingle();
  if (walletRow.error) throwDb(walletRow.error, "load wallet for ea rhive");
  const wallet = walletRow.data?.wallet_address as string | null;
  const walletCheck = await assessWalletForEarlyAdopters(wallet);
  const rhiveSnap = await rhiveBalanceForEligibilityRecheck(userId, wallet, { fresh: true });
  const minRhiveUsd = config.RHIVE_EA_APPLY_MIN_USD;
  const rhiveUsdValue = config.rhiveTiersEnabled ? rhiveSnap.input.rhiveUsdValue : 0;
  const walletLinked = rhiveSnap.input.walletLinkedForRhive;
  const meetsRhiveMinimum =
    config.rhiveTiersEnabled && walletLinked && rhiveUsdValue >= minRhiveUsd;
  const shortfall = meetsRhiveMinimum ? 0 : Math.max(0, minRhiveUsd - rhiveUsdValue);

  return {
    rhiveTiersEnabled: config.rhiveTiersEnabled,
    minRhiveUsd,
    priorityReviewUsd: config.RHIVE_EA_PRIORITY_USD,
    walletLinked,
    walletActivityOk: walletCheck.ok,
    walletMessage: walletCheck.message,
    rhiveUsdValue,
    rhiveBalanceCheckedAt: rhiveSnap.checkedAt,
    meetsRhiveMinimum,
    rhiveShortfallUsd: shortfall,
    rhivePriorityReview:
      rhiveUsdValue >= config.RHIVE_EA_PRIORITY_USD && walletLinked && config.rhiveTiersEnabled,
  };
}

export function assertEarlyAdopterRhiveApplyMinimum(snapshot: EarlyAdopterRhiveApplySnapshot): void {
  if (!config.rhiveTiersEnabled) {
    throw new HttpError(503, "$RHIVE Early Adopter requirements are not live yet");
  }
  if (!snapshot.walletLinked) {
    throw new HttpError(400, "Link a Solana wallet on your profile before applying");
  }
  if (!snapshot.meetsRhiveMinimum) {
    throw new HttpError(
      403,
      `Early Adopter applications require at least $${config.RHIVE_EA_APPLY_MIN_USD} of $RHIVE in your linked wallet (current ~$${snapshot.rhiveUsdValue.toFixed(2)}). Hold $RHIVE and try again.`,
      {
        minRhiveUsd: config.RHIVE_EA_APPLY_MIN_USD,
        rhiveUsdValue: snapshot.rhiveUsdValue,
        rhiveShortfallUsd: snapshot.rhiveShortfallUsd,
      },
    );
  }
}