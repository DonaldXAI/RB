import { config } from "../config.js";

type FounderRhive = {
  rhive_tier?: string | null;
  rhive_perks_opt_in?: boolean | null;
};

export function complianceQueuePriorityForRow(
  row: Record<string, unknown>,
  founder: FounderRhive | null,
): number {
  const fromCol = Number(row.compliance_queue_priority ?? 0);
  if (Number.isFinite(fromCol) && fromCol > 0) return fromCol;
  if (founder?.rhive_perks_opt_in === true && founder.rhive_tier === "gold") {
    return config.RHIVE_FOUNDER_GOLD_COMPLIANCE_PRIORITY;
  }
  return 0;
}

export function sortCampaignsForAdminReview<T extends { createdAt?: string | null; complianceQueuePriority?: number }>(
  campaigns: T[],
): T[] {
  return [...campaigns].sort((a, b) => {
    const pri = (b.complianceQueuePriority ?? 0) - (a.complianceQueuePriority ?? 0);
    if (pri !== 0) return pri;
    const aT = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bT = b.createdAt ? Date.parse(b.createdAt) : 0;
    return aT - bT;
  });
}