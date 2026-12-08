/** RaidHive-only $RHIVE utility tiers (USD value of tokens held). */
export type RhiveTier = "starter" | "silver" | "gold";

export const RHIVE_TIER_ORDER: RhiveTier[] = ["starter", "silver", "gold"];

export const RHIVE_GOLD_VIP_MINUTES = 10;
export const RHIVE_SILVER_EARLY_MINUTES = 3;

const MS_PER_MINUTE = 60 * 1000;

export function tierFromUsdValue(
  usdValue: number,
  thresholds: { silverUsd: number; goldUsd: number },
): RhiveTier {
  if (!Number.isFinite(usdValue) || usdValue <= 0) return "starter";
  if (usdValue >= thresholds.goldUsd) return "gold";
  if (usdValue >= thresholds.silverUsd) return "silver";
  return "starter";
}

/** +5% / +10% on top of X pay badge multiplier. */
export function rhivePayoutMultiplier(tier: RhiveTier): number {
  switch (tier) {
    case "gold":
      return 1.1;
    case "silver":
      return 1.05;
    default:
      return 1;
  }
}

/** Discount on platform fee (launch) — Silver 5%, Gold 10%. */
export function rhiveFounderFeeDiscountRate(tier: RhiveTier): number {
  switch (tier) {
    case "gold":
      return 0.1;
    case "silver":
      return 0.05;
    default:
      return 0;
  }
}

/** Gold: 10% off $100 ad slot list price. */
export function rhiveAdPriceUsdc(listPrice: number, tier: RhiveTier): number {
  if (tier !== "gold") return listPrice;
  return Math.round(listPrice * (1 - rhiveFounderFeeDiscountRate(tier)) * 1_000_000) / 1_000_000;
}

/**
 * Pool open times after campaign activation (`created_at` when deposit confirms).
 * Gold: immediate. Silver: after VIP window. Starter: 3 min after Silver opens.
 */
export function raidPoolOpensAtMs(activatedAtMs: number, tier: RhiveTier): number {
  const goldVipMs = RHIVE_GOLD_VIP_MINUTES * MS_PER_MINUTE;
  const silverEarlyMs = RHIVE_SILVER_EARLY_MINUTES * MS_PER_MINUTE;
  switch (tier) {
    case "gold":
      return activatedAtMs;
    case "silver":
      return activatedAtMs + goldVipMs;
    default:
      return activatedAtMs + goldVipMs + silverEarlyMs;
  }
}

export function canRaidPoolNow(activatedAtMs: number, tier: RhiveTier, nowMs = Date.now()): boolean {
  return nowMs >= raidPoolOpensAtMs(activatedAtMs, tier);
}

export function raidPoolClosedReason(tier: RhiveTier): string {
  if (tier === "gold") return "Campaign is not open for raids yet";
  if (tier === "silver") {
    return `Gold tier has ${RHIVE_GOLD_VIP_MINUTES}-minute VIP access. Silver opens shortly after.`;
  }
  return `Hold $RHIVE for Silver or Gold tier early access (${RHIVE_GOLD_VIP_MINUTES}m VIP, then +${RHIVE_SILVER_EARLY_MINUTES}m for Silver).`;
}

export function publicRhivePerks(tier: RhiveTier) {
  return {
    tier,
    payoutBonusPercent: tier === "gold" ? 10 : tier === "silver" ? 5 : 0,
    payoutMultiplier: rhivePayoutMultiplier(tier),
    founderFeeDiscountPercent: rhiveFounderFeeDiscountRate(tier) * 100,
    adSlotDiscountPercent: tier === "gold" ? 10 : 0,
    earlyPoolMinutes: tier === "gold" ? RHIVE_GOLD_VIP_MINUTES : tier === "silver" ? RHIVE_SILVER_EARLY_MINUTES : 0,
  };
}