import { asUsdc } from "../config.js";
import { buildProfileBadges } from "./badges.js";
import { maskPublicDisplayName, maskPublicUsername } from "./maskPublicUsername.js";
import { mapRhiveCosmetics } from "./rhiveCosmetics.js";

export type MapReputationOptions = {
  /** Full handles for the profile owner only (`GET /api/reputation/me`). */
  forOwner?: boolean;
};

export function mapReputation(row: Record<string, unknown>, options: MapReputationOptions = {}) {
  const strikes = Number(row.strikes ?? 0);
  const tier = (row.raider_tier as string | null) ?? "bronze";
  const profileBadges = buildProfileBadges(
    row.x_badge_type as string | null,
    row.is_crypto_verified as boolean | null,
    row.verification_status as string | null,
  );
  const rawUsername = (row.x_username as string | null) ?? null;
  const rawDisplayName = (row.display_name as string | null) ?? null;
  const redact = !options.forOwner;
  const rhiveCosmetics = mapRhiveCosmetics({
    rhive_tier: row.rhive_tier as string | null,
    rhive_perks_opt_in: row.rhive_perks_opt_in as boolean | null,
  });
  return {
    profileId: row.id,
    xUsername: redact ? maskPublicUsername(rawUsername) : rawUsername,
    displayName: redact ? maskPublicDisplayName(rawDisplayName, rawUsername) : rawDisplayName,
    xUsernameRedacted: redact && rawUsername ? true : undefined,
    raiderTier: tier,
    strikes,
    /** @deprecated use xBadgeType — X pay tier only */
    badgeType: profileBadges.xBadgeType,
    xBadgeType: profileBadges.xBadgeType,
    raidHiveVerified: profileBadges.raidHiveVerified,
    badges: profileBadges.badges,
    badgeMultiplier: asUsdc(row.badge_multiplier ?? 1),
    xFollowers: Number(row.x_followers ?? 0),
    totalEarnedUsdc: asUsdc(row.total_earned_usdc ?? 0),
    xFollowed: row.x_followed === true,
    tgJoined: row.tg_joined === true,
    isBanned: row.is_banned === true,
    reputationScore: Math.max(0, 100 - strikes * 15),
    level:
      strikes >= 3 ? "restricted" : tier === "gold" ? "elite" : tier === "silver" ? "trusted" : "standard",
    rhiveTier: (row.rhive_tier as string | null) ?? "starter",
    rhiveUsdValue: asUsdc(row.rhive_usd_value ?? 0),
    rhivePerksOptIn: row.rhive_perks_opt_in === true,
    rhiveGoldSpotlight: rhiveCosmetics.rhiveGoldSpotlight,
  };
}

export const reputationColumns =
  "id, x_username, display_name, raider_tier, strikes, x_badge_type, badge_multiplier, x_followers, total_earned_usdc, x_followed, tg_joined, is_banned, verification_status, is_crypto_verified, rhive_tier, rhive_usd_value, rhive_perks_opt_in";