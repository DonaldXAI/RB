import { config } from "../config.js";
import type { RhiveTier } from "../lib/rhiveTier.js";
import type { RhivePerksContext } from "./rhiveProfile.js";

export function founderComplianceQueuePriority(ctx: RhivePerksContext): number {
  if (!ctx.perksActive || ctx.activeTier !== "gold") return 0;
  return config.RHIVE_FOUNDER_GOLD_COMPLIANCE_PRIORITY;
}

export function adBannerQueuePriority(tier: RhiveTier, perksActive: boolean): number {
  if (!perksActive) return 0;
  if (tier === "gold") return config.RHIVE_AD_QUEUE_PRIORITY_GOLD;
  if (tier === "silver") return config.RHIVE_AD_QUEUE_PRIORITY_SILVER;
  return 0;
}