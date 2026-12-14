import { config, HttpError } from "../config.js";
import { tierFromUsdValue, type RhiveTier } from "../lib/rhiveTier.js";
import { logSecurityEvent } from "../lib/securityEventLog.js";
import { resolveRhiveTierForWallet } from "./rhiveBalance.js";
import { getRhivePerksContext, persistRhiveTierSnapshot, setRhivePerksOptIn, walletOnProfile } from "./rhiveProfile.js";
import type { RhivePerksContext } from "./rhiveProfile.js";
import { assertProfileOwnsExclusiveWallet } from "./eligibilityXRecheck.js";

export type RhivePerksEnforceResult = {
  ctx: RhivePerksContext;
  perksRevoked: boolean;
  message?: string;
};

/** Fresh on-chain balance; disables perks opt-in if below Silver threshold. */
export async function enforceRhivePerksForUser(
  userId: string,
  source: "bounty_submit" | "payout_request" | "perks_enable",
): Promise<RhivePerksEnforceResult> {
  const wallet = await walletOnProfile(userId);
  if (!wallet || !config.rhiveTiersEnabled) {
    const ctx = await getRhivePerksContext(userId);
    return { ctx, perksRevoked: false };
  }

  await assertProfileOwnsExclusiveWallet(userId, wallet);
  const snapshot = await resolveRhiveTierForWallet(wallet, { skipCache: true });
  await persistRhiveTierSnapshot(userId, snapshot);

  const effectiveTier: RhiveTier = tierFromUsdValue(snapshot.usdValue, {
    silverUsd: config.RHIVE_SILVER_USD,
    goldUsd: config.RHIVE_GOLD_USD,
  });

  const ctxBefore = await getRhivePerksContext(userId);
  if (!ctxBefore.perksOptIn) {
    return { ctx: ctxBefore, perksRevoked: false };
  }

  if (effectiveTier === "starter") {
    await setRhivePerksOptIn(userId, false);
    await logSecurityEvent({
      userId,
      kind: "rhive.perks_revoked",
      details: { source, usdValue: snapshot.usdValue, reason: "below_silver_threshold" },
    });
    const ctx = await getRhivePerksContext(userId);
    return {
      ctx,
      perksRevoked: true,
      message: "$RHIVE balance is below Silver — holder perks were turned off. Re-enable after you hold enough $RHIVE.",
    };
  }

  await logSecurityEvent({
    userId,
    kind: "rhive.perks_enforced",
    details: { source, tier: effectiveTier, usdValue: snapshot.usdValue },
  });

  const ctx = await getRhivePerksContext(userId, { refresh: false });
  if (!ctx.perksActive && ctx.perksOptIn) {
    throw new HttpError(503, "Could not refresh $RHIVE perks");
  }
  return { ctx, perksRevoked: false };
}