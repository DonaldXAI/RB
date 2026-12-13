import { asUsdc } from "../config.js";
import { fundedBountyCategories } from "./bountyCategories.js";

/** Lovable / engagement-era columns still present on some Supabase DBs (see sql/campaigns_lovable_legacy_launch.sql). */
export function legacyCampaignLaunchColumns(input: {
  baseRates: Partial<Record<string, number>>;
}): Record<string, unknown> {
  const allowedActions = fundedBountyCategories(input.baseRates);
  const fundedRates = allowedActions.map((cat) => Number(input.baseRates[cat] ?? 0)).filter((r) => r > 0);
  const rewardPerAction = fundedRates.length ? Math.max(...fundedRates) : 1;

  return {
    allowed_actions: allowedActions,
    reward_per_action_usdc: asUsdc(rewardPerAction),
  };
}