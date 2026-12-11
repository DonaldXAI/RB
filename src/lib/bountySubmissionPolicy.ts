import type { BountyCategory } from "./bountyCategories.js";
import {
  CATEGORIES_MAY_USE_X_POST,
  CATEGORIES_URL_OPTIONAL,
} from "./bountyCategories.js";

export type CampaignSubmitContext = {
  status: string;
  ends_at: string;
  requires_x_post?: boolean | null;
  requiresXPost?: boolean;
};

export function campaignRequiresXPost(campaign: CampaignSubmitContext): boolean {
  return campaign.requires_x_post === true || campaign.requiresXPost === true;
}

/** Whether https deliverableUrl is required for this category on this campaign. */
export function deliverableUrlRequired(
  category: BountyCategory,
  requiresXPost: boolean,
): boolean {
  if (requiresXPost) {
    if (!CATEGORIES_MAY_USE_X_POST.has(category)) return false;
    return true;
  }
  return !CATEGORIES_URL_OPTIONAL.has(category);
}

export function xPostPolicyLabel(requiresXPost: boolean): "required" | "optional" {
  return requiresXPost ? "required" : "optional";
}

export function campaignAcceptingSubmissions(campaign: CampaignSubmitContext): boolean {
  return campaign.status === "active" && Date.parse(campaign.ends_at) > Date.now();
}

export function submissionResubmitEligible(input: {
  submissionStatus: string;
  resubmitAllowed: boolean;
  campaign: CampaignSubmitContext;
}): { eligible: boolean; reason: string | null } {
  if (input.submissionStatus !== "rejected") {
    return { eligible: false, reason: "Only rejected submissions can be resubmitted." };
  }
  if (!input.resubmitAllowed) {
    return { eligible: false, reason: "This rejection is final for this bounty." };
  }
  if (input.campaign.status !== "active") {
    return { eligible: false, reason: "This bounty is no longer active." };
  }
  if (Date.parse(input.campaign.ends_at) <= Date.now()) {
    return { eligible: false, reason: "This bounty has ended." };
  }
  return { eligible: true, reason: null };
}