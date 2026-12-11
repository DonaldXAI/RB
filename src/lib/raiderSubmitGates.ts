import { HttpError } from "../config.js";
import { creatorRulesAccepted } from "./creatorRules.js";

export type RaiderSubmitProfile = {
  x_followers?: number | string | null;
  verification_status?: string | null;
  is_crypto_verified?: boolean | null;
  ai_verification_notes?: unknown;
};

export type RaiderSubmitCampaign = {
  min_followers?: number | string | null;
};

export function assertRaiderCanSubmitWork(profile: RaiderSubmitProfile, campaign: RaiderSubmitCampaign): void {
  const notes = (profile.ai_verification_notes ?? {}) as Record<string, unknown>;
  if (!creatorRulesAccepted(notes)) {
    throw new HttpError(403, "Accept the current RaidHive creator rules before submitting work.");
  }

  if (profile.is_crypto_verified !== true || profile.verification_status !== "verified") {
    throw new HttpError(403, "Complete RaidHive eligibility verification before submitting work.");
  }

  const minFollowers = Number(campaign.min_followers ?? 0);
  if (minFollowers > 0) {
    const followers = Number(profile.x_followers ?? 0);
    if (!Number.isFinite(followers) || followers < minFollowers) {
      throw new HttpError(403, `This bounty requires at least ${minFollowers} X followers on your profile.`);
    }
  }
}