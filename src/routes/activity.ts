import { Router } from "express";
import { publicCacheSeconds } from "../middleware/publicCache.js";
import { asUsdc, supabase, throwDb } from "../config.js";
import { BOUNTY_CATEGORY_LABELS, type BountyCategory } from "../lib/bountyCategories.js";

const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 30;

type FeedItem = {
  id: string;
  type: "bounty_verified" | "campaign_activated" | "payout_paid";
  title: string;
  body: string;
  createdAt: string;
  campaignId?: string;
  amountUsdc?: number;
};

router.get("/feed", publicCacheSeconds(30), async (_req, res, next) => {
  try {
    const since = new Date(Date.now() - WINDOW_DAYS * DAY_MS).toISOString();
    const items: FeedItem[] = [];

    const [subs, campaigns, payouts] = await Promise.all([
      supabase
        .from("submissions")
        .select("id, campaign_id, action_type, earned_usdc, created_at, campaigns(project_name)")
        .eq("status", "verified")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
      supabase
        .from("campaigns")
        .select("id, project_name, total_budget_usdc, created_at, status")
        .eq("status", "active")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(20),
      supabase
        .from("payout_requests")
        .select("id, net_amount_usdc, processed_at, created_at, status")
        .eq("status", "paid")
        .gte("created_at", since)
        .order("processed_at", { ascending: false })
        .limit(20),
    ]);

    if (subs.error) throwDb(subs.error, "activity submissions");
    if (campaigns.error) throwDb(campaigns.error, "activity campaigns");
    if (payouts.error) throwDb(payouts.error, "activity payouts");

    for (const row of subs.data ?? []) {
      const project = (row.campaigns as { project_name?: string | null } | null)?.project_name ?? "A bounty pool";
      const cat = row.action_type as string;
      const label =
        Object.prototype.hasOwnProperty.call(BOUNTY_CATEGORY_LABELS, cat)
          ? BOUNTY_CATEGORY_LABELS[cat as BountyCategory]
          : cat;
      const amount = asUsdc(row.earned_usdc);
      items.push({
        id: `sub-${row.id}`,
        type: "bounty_verified",
        title: "Bounty approved",
        body: `${project} — ${label}${amount > 0 ? ` · ${amount} USDC` : ""}`,
        createdAt: row.created_at as string,
        campaignId: row.campaign_id as string,
        amountUsdc: amount > 0 ? amount : undefined,
      });
    }

    for (const row of campaigns.data ?? []) {
      const budget = asUsdc(row.total_budget_usdc);
      items.push({
        id: `camp-${row.id}`,
        type: "campaign_activated",
        title: "New bounty pool live",
        body: `${row.project_name ?? "Project"} · ${budget} USDC pool`,
        createdAt: row.created_at as string,
        campaignId: row.id as string,
        amountUsdc: budget > 0 ? budget : undefined,
      });
    }

    for (const row of payouts.data ?? []) {
      const at = (row.processed_at as string | null) ?? (row.created_at as string);
      const net = asUsdc(row.net_amount_usdc);
      items.push({
        id: `pay-${row.id}`,
        type: "payout_paid",
        title: "Creator payout sent",
        body: `${net} USDC withdrawn`,
        createdAt: at,
        amountUsdc: net,
      });
    }

    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    res.json({
      ok: true,
      windowDays: WINDOW_DAYS,
      items: items.slice(0, 50),
    });
  } catch (error) {
    next(error);
  }
});

export default router;