import { asUsdc, supabase, throwDb } from "../config.js";
import { mapPublicCampaign, PUBLIC_CAMPAIGN_COLUMNS } from "./campaignPublic.js";
import { loadPublicAdSlotsPayload } from "./adSlotsPublic.js";
import { mapReputation, reputationColumns } from "./reputation.js";
import { cached } from "./shortCache.js";
import { BOUNTY_CATEGORY_LABELS, type BountyCategory } from "./bountyCategories.js";

const BOOTSTRAP_TTL_MS = 45_000;

export async function loadHomeBootstrap(input: {
  browseLimit: number;
  leaderboardLimit: number;
}) {
  const key = `home:bootstrap:${input.browseLimit}:${input.leaderboardLimit}`;
  return cached(key, BOOTSTRAP_TTL_MS, async () => {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const [browseRows, ads, feedSubs, leaderboardRows] = await Promise.all([
      supabase
        .from("campaigns")
        .select(PUBLIC_CAMPAIGN_COLUMNS)
        .in("status", ["active", "paused"])
        .gt("ends_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(input.browseLimit),
      loadPublicAdSlotsPayload(),
      supabase
        .from("submissions")
        .select("id, campaign_id, action_type, earned_usdc, created_at, campaigns(project_name)")
        .eq("status", "verified")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(15),
      supabase
        .from("profiles")
        .select(reputationColumns)
        .eq("is_banned", false)
        .order("total_earned_usdc", { ascending: false })
        .limit(input.leaderboardLimit),
    ]);

    if (browseRows.error) throwDb(browseRows.error, "bootstrap browse");
    if (feedSubs.error) throwDb(feedSubs.error, "bootstrap feed");
    if (leaderboardRows.error) throwDb(leaderboardRows.error, "bootstrap leaderboard");

    const activityPreview = (feedSubs.data ?? []).slice(0, 10).map((row) => {
      const cat = String(row.action_type ?? "");
      const label =
        cat in BOUNTY_CATEGORY_LABELS ? BOUNTY_CATEGORY_LABELS[cat as BountyCategory] : cat;
      const project = (row.campaigns as { project_name?: string | null } | null)?.project_name ?? "A bounty pool";
      return {
        id: `submission:${row.id}`,
        type: "bounty_verified" as const,
        title: "Bounty approved",
        body: `${project} — ${label}`,
        createdAt: row.created_at,
        campaignId: row.campaign_id,
        amountUsdc: asUsdc(row.earned_usdc),
      };
    });

    const leaderboard = (leaderboardRows.data ?? []).map((row, index) => {
      const rep = mapReputation(row as Record<string, unknown>);
      return {
        rank: index + 1,
        profileId: rep.profileId,
        displayName: rep.displayName,
        xUsername: rep.xUsername,
        totalEarnedUsdc: rep.totalEarnedUsdc,
        xBadgeType: rep.xBadgeType,
        raidHiveVerified: rep.raidHiveVerified,
        badges: rep.badges,
      };
    });

    return {
      ok: true as const,
      cachedTtlSeconds: Math.round(BOOTSTRAP_TTL_MS / 1000),
      browse: {
        ok: true,
        campaigns: (browseRows.data ?? []).map((row) => mapPublicCampaign(row as Record<string, unknown>)),
      },
      ads,
      activity: { ok: true, windowDays: 30, items: activityPreview },
      leaderboard: { ok: true, limit: input.leaderboardLimit, entries: leaderboard },
    };
  });
}