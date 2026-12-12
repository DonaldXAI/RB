import { asUsdc } from "../config.js";
import { BOUNTY_CATEGORY_LABELS, type BountyCategory } from "./bountyCategories.js";
import { dollarTickerLabel } from "./promoTicker.js";
import { xPostPolicyLabel } from "./bountySubmissionPolicy.js";

export const PUBLIC_CAMPAIGN_COLUMNS =
  "id, status, project_name, project_handle, promo_ticker, project_url, project_brief, deliverable_requirements, requires_x_post, disclosure_required, min_followers, base_rates, remaining_budget_usdc, total_budget_usdc, ends_at, created_at";

export type CampaignBrowseRow = Record<string, unknown>;

export function mapPublicCampaign(row: CampaignBrowseRow) {
  const baseRates = (row.base_rates as Record<string, number>) ?? {};
  const bountyRates = Object.fromEntries(
    Object.entries(baseRates).filter(([key, value]) => {
      return Object.prototype.hasOwnProperty.call(BOUNTY_CATEGORY_LABELS, key) && Number(value) > 0;
    }),
  ) as Partial<Record<BountyCategory, number>>;

  return {
    campaignId: row.id,
    bountyId: row.id,
    status: row.status,
    projectName: row.project_name ?? null,
    projectHandle: row.project_handle ?? null,
    promoTicker: dollarTickerLabel(row.promo_ticker as string | null | undefined),
    projectUrl: (row.project_url as string | null | undefined) ?? null,
    projectBrief: row.project_brief ?? "",
    deliverableRequirements: row.deliverable_requirements ?? "",
    requiresXPost: row.requires_x_post === true,
    /** `required` when requiresXPost — do not show “voluntary X post” copy. */
    xPostPolicy: xPostPolicyLabel(row.requires_x_post === true),
    disclosureRequired: row.disclosure_required !== false,
    minFollowers: Number(row.min_followers ?? 0),
    bountyRates,
    /** @deprecated Use bountyRates */
    baseRates: bountyRates,
    remainingBudgetUsdc: asUsdc(row.remaining_budget_usdc),
    totalBudgetUsdc: asUsdc(row.total_budget_usdc),
    endsAt: row.ends_at,
    createdAt: row.created_at,
  };
}