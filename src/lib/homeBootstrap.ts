import { asUsdc, supabase, throwDb } from "../config.js";
import { mapPublicCampaign, PUBLIC_CAMPAIGN_COLUMNS } from "./campaignPublic.js";
import { loadPublicAdSlotsPayload } from "./adSlotsPublic.js";
import { mapReputation, reputationColumns } from "./reputation.js";
import { cached } from "./shortCache.js";
import { BOUNTY_CATEGORY_LABELS, type BountyCategory } from "./bountyCategories.js";
import { publicBountyCategoryCatalog } from "./bountyCategoriesPublic.js";

const BOOTSTRAP_TTL_MS = 45_000;

function mapLeaderboardRows(rows: Record<string, unknown>[]) {
  return rows.map((row, index) => {
    const rep = mapReputation(row);
    return {
      rank: index + 1,
      profileId: rep.profileId,
      displayName: rep.displayName,
      xUsername: rep.xUsername,
      xUsernameRedacted: rep.xUsernameRedacted,
      totalEarnedUsdc: rep.totalEarnedUsdc,
      xBadgeType: rep.xBadgeType,
      raidHiveVerified: rep.raidHiveVerified,
      badges: rep.badges,
    };
  });
}

export async function loadHomeBootstrap(input: {
  browseLimit: number;
  leaderboardLimit: number;
  includeCategories: boolean;
}) {
  const key = `home:bootstrap:${input.browseLimit}:${input.leaderboardLimit}:${input.includeCategories}`;
  return cached(key, BOOTSTRAP_TTL_MS, async () => {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const now = new Date().toISOString();

    const feedPromise = supabase
      .from("submissions")
      .select("id, campaign_id, action_type, earned_usdc, created_at, campaigns(project_name)")
      .eq("status", "verified")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(15);

    const parallel: [
      ReturnType<typeof loadPublicAdSlotsPayload>,
      typeof feedPromise,
      Promise<null | Awaited<ReturnType<typeof browseSlice>>>,
      Promise<null | Awaited<ReturnType<typeof leaderboardSlice>>>,
    ] = [
      loadPublicAdSlotsPayload(),
      feedPromise,
      input.browseLimit > 0 ? browseSlice(input.browseLimit, now) : Promise.resolve(null),
      input.leaderboardLimit > 0 ? leaderboardSlice(input.leaderboardLimit) : Promise.resolve(null),
    ];

    const [ads, feedSubs, browsePayload, leaderboardPayload] = await Promise.all(parallel);
    if (feedSubs.error) throwDb(feedSubs.error, "bootstrap feed");

    const activityPreview = (feedSubs.data ?? []).slice(0, 10).map((row) => {
      const cat = String(row.action_type ?? "");
      const label =
        cat in BOUNTY_CATEGORY_LABELS ? BOUNTY_CATEGORY_LABELS[cat as BountyCategory] : cat;
      const project =
        (row.campaigns as { project_name?: string | null } | null)?.project_name ?? "A bounty pool";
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

    return {
      ok: true as const,
      cachedTtlSeconds: Math.round(BOOTSTRAP_TTL_MS / 1000),
      browse: browsePayload,
      ads,
      activity: { ok: true, windowDays: 30, items: activityPreview },
      leaderboard: leaderboardPayload,
      categories: input.includeCategories
        ? { ok: true as const, categories: publicBountyCategoryCatalog(false) }
        : null,
    };
  });
}

async function browseSlice(limit: number, now: string) {
  const [rows, counted] = await Promise.all([
    supabase
      .from("campaigns")
      .select(PUBLIC_CAMPAIGN_COLUMNS)
      .in("status", ["active", "paused"])
      .gt("ends_at", now)
      .order("created_at", { ascending: false })
      .limit(limit),
    supabase
      .from("campaigns")
      .select("id", { count: "exact", head: true })
      .in("status", ["active", "paused"])
      .gt("ends_at", now),
  ]);
  if (rows.error) throwDb(rows.error, "bootstrap browse");
  if (counted.error) throwDb(counted.error, "bootstrap browse count");
  const campaigns = (rows.data ?? []).map((row) => mapPublicCampaign(row as Record<string, unknown>));
  const total = counted.count ?? campaigns.length;
  return {
    ok: true as const,
    limit,
    total,
    hasMore: total > campaigns.length,
    campaigns,
  };
}

async function leaderboardSlice(limit: number) {
  const rows = await supabase
    .from("profiles")
    .select(reputationColumns)
    .eq("is_banned", false)
    .order("total_earned_usdc", { ascending: false })
    .limit(limit);
  if (rows.error) throwDb(rows.error, "bootstrap leaderboard");
  return {
    ok: true as const,
    limit,
    entries: mapLeaderboardRows((rows.data ?? []) as Record<string, unknown>[]),
  };
}