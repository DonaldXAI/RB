import { asUsdc } from "../config.js";
import { BOUNTY_CATEGORY_LABELS, isBountyCategory } from "./bountyCategories.js";

type SubmissionRow = {
  id: string;
  campaign_id: string;
  raider_id: string;
  action_type: string;
  deliverable_url?: string | null;
  deliverable_text?: string | null;
  tweet_url?: string | null;
  tweet_text?: string | null;
  status: string;
  earned_usdc?: unknown;
  vests_at?: string | null;
  vested?: boolean | null;
  ai_reason?: string | null;
  flagged_by_creator?: boolean | null;
  flag_reason?: string | null;
  resubmit_allowed?: boolean | null;
  created_at?: string;
  [key: string]: unknown;
};

export const ADMIN_SUBMISSION_LIST_SELECT =
  "id, campaign_id, raider_id, action_type, deliverable_url, deliverable_text, tweet_url, tweet_text, status, earned_usdc, vests_at, vested, ai_reason, flagged_by_creator, flag_reason, resubmit_allowed, created_at, raider:profiles!raider_id (id, x_username, display_name, strikes, is_banned), campaign:campaigns (id, project_name, status, founder_id)";

export function mapAdminSubmission(row: SubmissionRow) {
  const raiderRaw = row.raider as Record<string, unknown> | Record<string, unknown>[] | undefined;
  const raider = Array.isArray(raiderRaw) ? raiderRaw[0] : raiderRaw;
  const campRaw = row.campaign as Record<string, unknown> | Record<string, unknown>[] | undefined;
  const campaign = Array.isArray(campRaw) ? campRaw[0] : campRaw;
  const cat = String(row.action_type ?? "");
  const deliverableUrl = (row.deliverable_url ?? row.tweet_url ?? "") || null;
  const deliverableText = (row.deliverable_text ?? row.tweet_text ?? "") || "";

  return {
    submissionId: row.id,
    campaignId: row.campaign_id,
    raiderId: row.raider_id,
    bountyCategory: cat,
    categoryLabel: isBountyCategory(cat) ? BOUNTY_CATEGORY_LABELS[cat] : cat,
    deliverableUrl,
    deliverableTextPreview: deliverableText.slice(0, 500),
    status: row.status,
    earnedUsdc: asUsdc(row.earned_usdc),
    vestsAt: row.vests_at ?? null,
    vested: row.vested === true,
    aiReason: row.ai_reason ?? "",
    flaggedByCreator: row.flagged_by_creator === true,
    flagReason: row.flag_reason ?? null,
    resubmitAllowed: row.resubmit_allowed !== false,
    createdAt: row.created_at ?? null,
    raider: raider
      ? {
          profileId: raider.id as string,
          xUsername: (raider.x_username as string | null) ?? null,
          displayName: (raider.display_name as string | null) ?? null,
          strikes: Number(raider.strikes ?? 0),
          isBanned: raider.is_banned === true,
        }
      : null,
    campaign: campaign
      ? {
          campaignId: campaign.id as string,
          projectName: (campaign.project_name as string | null) ?? null,
          status: (campaign.status as string) ?? "",
          founderId: (campaign.founder_id as string) ?? "",
        }
      : null,
  };
}