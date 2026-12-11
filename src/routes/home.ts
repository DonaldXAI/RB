import { Router } from "express";
import { z } from "zod";
import { loadHomeBootstrap } from "../lib/homeBootstrap.js";
import { publicCacheSeconds } from "../middleware/publicCache.js";

const router = Router();

const limits = z.object({
  browseLimit: z.coerce.number().int().min(1).max(30).default(12),
  leaderboardLimit: z.coerce.number().int().min(1).max(25).default(10),
});

/** One round-trip for homepage critical path (browse + banners + activity preview + leaderboard). */
router.get("/bootstrap", publicCacheSeconds(30), async (req, res, next) => {
  try {
    const { browseLimit, leaderboardLimit } = limits.parse(req.query);
    const payload = await loadHomeBootstrap({ browseLimit, leaderboardLimit });
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

export default router;