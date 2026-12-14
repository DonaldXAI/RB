import { asUsdc } from "../config.js";
import { complianceQueuePriorityForRow } from "./adminCampaignSort.js";

type CampaignRow = Record<string, unknown> & {
  id: string;
  founder_id: string;
  status: string;
  project_name?: string | null;
  project_brief?: string | null;
  deliverable_requirements?: string | null;
  requires_x_post?: boolean | null;
  disclosure_required?: boolean | null;
  base_rates?: Record<string, number> | null;
  total_budget_usdc?: unknown;
  remaining_budget_usdc?: unknown;
  ends_at?: string | null;
  created_at?: string;
  admin_compliance_reviewed_at?: string | null;
  admin_compliance_rejection_reason?: string | null;
};

type FounderEmbed = {
  id?: string;
  x_username?: string | null;
  display_name?: string | null;
  wallet_address?: string | null;
  rhive_tier?: string | null;
  rhive_perks_opt_in?: boolean | null;
} | null;

export function mapAdminCampaign(row: CampaignRow) {
  const founderRaw = row.founder as FounderEmbed | FounderEmbed[] | undefined;
  const founder = Array.isArray(founderRaw) ? founderRaw[0] : founderRaw ?? null;
  const rates = (row.base_rates ?? {}) as Record<string, number>;

  return {
    campaignId: row.id,
    founderId: row.founder_id,
    status: row.status,
    projectName: row.project_name ?? null,
    projectBrief: row.project_brief ?? "",
    deliverableRequirements: row.deliverable_requirements ?? "",
    requiresXPost: row.requires_x_post === true,
    disclosureRequired: row.disclosure_required !== false,
    bountyRates: rates,
    totalBudgetUsdc: asUsdc(row.total_budget_usdc),
    remainingBudgetUsdc: asUsdc(row.remaining_budget_usdc),
    endsAt: row.ends_at ?? null,
    createdAt: row.created_at ?? null,
    adminComplianceReviewedAt: row.admin_compliance_reviewed_at ?? null,
    adminComplianceRejectionReason: row.admin_compliance_rejection_reason ?? null,
    complianceQueuePriority: complianceQueuePriorityForRow(row, founder),
    founder: founder
      ? {
          profileId: founder.id ?? row.founder_id,
          xUsername: founder.x_username ?? null,
          displayName: founder.display_name ?? null,
          walletAddress: founder.wallet_address ?? null,
        }
      : null,
  };
}

export const ADMIN_CAMPAIGN_LIST_COLUMNS =
  "id, founder_id, status, project_name, project_brief, deliverable_requirements, requires_x_post, disclosure_required, base_rates, total_budget_usdc, remaining_budget_usdc, ends_at, admin_compliance_reviewed_at, admin_compliance_rejection_reason, compliance_queue_priority, created_at";

export const ADMIN_CAMPAIGN_LIST_SELECT = `${ADMIN_CAMPAIGN_LIST_COLUMNS}, founder:profiles!founder_id (id, x_username, display_name, wallet_address, rhive_tier, rhive_perks_opt_in)`;