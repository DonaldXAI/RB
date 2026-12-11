import { Router } from "express";
import { z } from "zod";
import { loadHomeBootstrap } from "../lib/homeBootstrap.js";
import { publicCacheSeconds } from "../middleware/publicCache.js";

const router = Router();

const limits = z.object({
  /** 0 = omit browse (use GET /api/campaigns/browse for 12 → 50 two-phase). */
  browseLimit: z.coerce.number().int().min(0).max(50).default(0),
  leaderboardLimit: z.coerce.number().int().min(0).max(50).default(0),
  includeCategories: z
    .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
    .optional()
    .transform((v) => v === "true" || v === "1" || v === undefined),
});

/** One round-trip for homepage critical path (browse + banners + activity preview + leaderboard). */
router.get("/bootstrap", publicCacheSeconds(30), async (req, res, next) => {
  try {
    const { browseLimit, leaderboardLimit, includeCategories } = limits.parse(req.query);
    const payload = await loadHomeBootstrap({ browseLimit, leaderboardLimit, includeCategories });
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

export default router;