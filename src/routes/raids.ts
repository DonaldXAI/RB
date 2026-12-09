import { Router } from "express";
import { z } from "zod";
import { asUsdc, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { BOUNTY_CATEGORY_LABELS, isBountyCategory } from "../lib/bountyCategories.js";
import { PUBLIC_CAMPAIGN_COLUMNS } from "../lib/campaignPublic.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { bountiesSubmitLimiter } from "../middleware/rateLimits.js";
import { bountySubmitHandler } from "./bounties.js";

const router = Router();

const historyLimit = z.coerce.number().int().min(1).max(100).default(50);

router.get("/history", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const limit = historyLimit.parse(req.query.limit ?? 50);
    const rows = await supabase
      .from("submissions")
      .select(
        `id, campaign_id, action_type, deliverable_url, tweet_url, status, earned_usdc, vests_at, vested, ai_reason, created_at,
        campaigns (id, project_name, project_handle, status, ends_at)`,
      )
      .eq("raider_id", user.id)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (rows.error) throwDb(rows.error, "load submission history");
    const history = (rows.data ?? []).map((row) => {
      const cat = String(row.action_type ?? "");
      return {
        submissionId: row.id,
        campaignId: row.campaign_id,
        bountyCategory: cat,
        categoryLabel: isBountyCategory(cat) ? BOUNTY_CATEGORY_LABELS[cat] : cat,
        deliverableUrl: row.deliverable_url ?? row.tweet_url,
        status: row.status,
        earnedUsdc: asUsdc(row.earned_usdc),
        vestsAt: row.vests_at,
        vested: row.vested,
        aiReason: row.ai_reason,
        createdAt: row.created_at,
        campaign: row.campaigns,
      };
    });
    res.json({ ok: true, history });
  } catch (error) {
    next(error);
  }
});

router.use(requireUser);

router.get("/saved", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const rows = await supabase
      .from("saved_campaigns")
      .select(`campaign_id, created_at, campaigns (${PUBLIC_CAMPAIGN_COLUMNS})`)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (rows.error) throwDb(rows.error, "load saved bounties");
    res.json({
      ok: true,
      saved: (rows.data ?? []).map((row) => ({
        campaignId: row.campaign_id,
        savedAt: row.created_at,
        campaign: row.campaigns,
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/saved", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(z.object({ campaignId: z.string().uuid() }), req.body);
    const campaign = await supabase.from("campaigns").select("id, status").eq("id", body.campaignId).maybeSingle();
    if (campaign.error) throwDb(campaign.error, "load bounty");
    if (!campaign.data) throw new HttpError(404, "Bounty not found");
    if (!["active", "paused"].includes(campaign.data.status as string)) {
      throw new HttpError(409, "Only active bounties can be saved");
    }
    await supabase
      .from("saved_campaigns")
      .upsert({ user_id: user.id, campaign_id: body.campaignId }, { onConflict: "user_id,campaign_id" });
    res.json({ ok: true, campaignId: body.campaignId });
  } catch (error) {
    next(error);
  }
});

router.post("/saved/delete", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(z.object({ campaignId: z.string().uuid() }), req.body);
    const removed = await supabase
      .from("saved_campaigns")
      .delete()
      .eq("user_id", user.id)
      .eq("campaign_id", body.campaignId)
      .select("campaign_id")
      .maybeSingle();
    if (removed.error) throwDb(removed.error, "unsave bounty");
    if (!removed.data) throw new HttpError(404, "Saved bounty not found");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

router.post("/submit", bountiesSubmitLimiter, bountySubmitHandler);
router.post("/resubmit", bountiesSubmitLimiter, bountySubmitHandler);

/** @deprecated Use bountySubmitHandler */
export const raidVerifyHandler = bountySubmitHandler;

export default router;