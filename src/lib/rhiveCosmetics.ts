import type { RhiveTier } from "./rhiveTier.js";

/** Gold + perks opt-in → optional leaderboard spotlight (cosmetic only). */
export function rhiveGoldSpotlight(
  rhiveTier: string | null | undefined,
  perksOptIn: boolean | null | undefined,
): boolean {
  return perksOptIn === true && rhiveTier === "gold";
}

export function mapRhiveCosmetics(row: {
  rhive_tier?: string | null;
  rhive_perks_opt_in?: boolean | null;
}): { rhiveGoldSpotlight: boolean; rhiveTier: RhiveTier | "starter" } {
  const tier = (row.rhive_tier as RhiveTier | null) ?? "starter";
  return {
    rhiveTier: tier,
    rhiveGoldSpotlight: rhiveGoldSpotlight(tier, row.rhive_perks_opt_in),
  };
}