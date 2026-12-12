import { HttpError } from "../config.js";

/** Allowed bounty pool lengths at launch (and in the launch form). */
export const CAMPAIGN_LAUNCH_DURATION_HOURS = [24, 48, 72, 168] as const;

export type CampaignLaunchDurationHours = (typeof CAMPAIGN_LAUNCH_DURATION_HOURS)[number];

export const DEFAULT_CAMPAIGN_LAUNCH_DURATION_HOURS: CampaignLaunchDurationHours = 72;

export const CAMPAIGN_LAUNCH_DURATION_OPTIONS: ReadonlyArray<{ hours: CampaignLaunchDurationHours; label: string }> =
  [
    { hours: 24, label: "24 hours" },
    { hours: 48, label: "48 hours" },
    { hours: 72, label: "72 hours" },
    { hours: 168, label: "7 days" },
  ];

/** Extra time when extending an ended pool with budget left (not full-week extend). */
export const CAMPAIGN_EXTEND_EXTRA_HOURS = [24, 48, 72] as const;

export type CampaignExtendExtraHours = (typeof CAMPAIGN_EXTEND_EXTRA_HOURS)[number];

export function parseLaunchDurationHours(raw?: number | null): CampaignLaunchDurationHours {
  const hours = raw ?? DEFAULT_CAMPAIGN_LAUNCH_DURATION_HOURS;
  if (!(CAMPAIGN_LAUNCH_DURATION_HOURS as readonly number[]).includes(hours)) {
    throw new HttpError(400, "Duration must be 24, 48, 72, or 168 hours (7 days).");
  }
  return hours as CampaignLaunchDurationHours;
}

export function parseExtendExtraHours(raw: number): CampaignExtendExtraHours {
  if (!(CAMPAIGN_EXTEND_EXTRA_HOURS as readonly number[]).includes(raw)) {
    throw new HttpError(400, "extraHours must be 24, 48, or 72.");
  }
  return raw as CampaignExtendExtraHours;
}