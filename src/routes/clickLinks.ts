import { Router } from "express";
import { z } from "zod";
import { HttpError, parseParams, supabase, throwDb } from "../config.js";
import { bumpAdStat } from "../lib/adStats.js";
import { adsClickLimiter } from "../middleware/rateLimits.js";

const router = Router();
const bookingId = z.string().uuid();

async function recordClick(id: string): Promise<{ targetUrl: string; clicks: number }> {
  const clicks = await bumpAdStat(id, "clicks");
  const row = await supabase.from("ad_banner_bookings").select("target_url").eq("id", id).maybeSingle();
  if (row.error) throwDb(row.error, "load ad target");
  if (!row.data?.target_url) throw new HttpError(404, "Ad has no target URL");
  return { targetUrl: row.data.target_url as string, clicks };
}

router.get("/:id", adsClickLimiter, async (req, res, next) => {
  try {
    const id = parseParams(bookingId, req.params.id);
    const result = await recordClick(id);
    res.json({
      ok: true,
      bookingId: id,
      url: result.targetUrl,
      targetUrl: result.targetUrl,
      clicks: result.clicks,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:id", adsClickLimiter, async (req, res, next) => {
  try {
    const id = parseParams(bookingId, req.params.id);
    const result = await recordClick(id);
    res.json({ ok: true, bookingId: id, url: result.targetUrl, clicks: result.clicks });
  } catch (error) {
    next(error);
  }
});

export default router;