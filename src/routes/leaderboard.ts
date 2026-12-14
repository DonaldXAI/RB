import { Router } from "express";
import { publicCacheSeconds } from "../middleware/publicCache.js";
import { z } from "zod";
import { supabase, throwDb } from "../config.js";
import { mapReputation, reputationColumns } from "../lib/reputation.js";

const router = Router();

const limitSchema = z.coerce.number().int().min(1).max(100).default(25);

router.get("/", publicCacheSeconds(60), async (req, res, next) => {
  try {
    const limit = limitSchema.parse(req.query.limit ?? 25);
    const [rows, counted] = await Promise.all([
      supabase
        .from("profiles")
        .select(reputationColumns)
        .eq("is_banned", false)
        .order("total_earned_usdc", { ascending: false })
        .limit(limit),
      supabase
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("is_banned", false),
    ]);
    if (rows.error) throwDb(rows.error, "load leaderboard");
    if (counted.error) throwDb(counted.error, "count leaderboard");

    const entries = (rows.data ?? []).map((row, index) => {
      const rep = mapReputation(row as Record<string, unknown>);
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
        rhiveGoldSpotlight: rep.rhiveGoldSpotlight,
        rhiveTier: rep.rhiveTier,
      };
    });

    const total = counted.count ?? entries.length;
    res.json({
      ok: true,
      limit,
      total,
      hasMore: total > entries.length,
      entries,
    });
  } catch (error) {
    next(error);
  }
});

export default router;