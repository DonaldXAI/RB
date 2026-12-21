import { Router } from "express";
import { z } from "zod";
import { AD_VISIBLE_SLOT_COUNT, asUsdc, HttpError, parseBody, parseParams, supabase, throwDb, VESTING_HOURS } from "../config.js";
import { logAdminAction, logAdminActionOrThrow } from "../middleware/audit.js";
import { adminUnlockCherryXLink, loadCherryXReview } from "../services/cherryXProfile.js";
import { requireAdmin } from "../middleware/adminAuth.js";
import { verifyBatchPayoutTx } from "../services/helius.js";
import { resendCampaignFundedBroadcast } from "../services/campaignBroadcasts.js";
import {
  broadcastBuybackReceipt,
  createBuybackReceipt,
  loadBuybackReceiptById,
  raidhiveRevenueBreakdown,
} from "../services/rhiveBuybackBroadcast.js";
import {
  ADMIN_BUYBACK_RECEIPT_LIST_COLUMNS,
  mapAdminBuybackReceipt,
  type BuybackReceiptRow,
} from "../lib/adminRhive.js";
import { ADMIN_CAMPAIGN_LIST_SELECT, mapAdminCampaign } from "../lib/adminCampaign.js";
import { sortCampaignsForAdminReview } from "../lib/adminCampaignSort.js";
import { ADMIN_PAYOUT_LIST_SELECT, mapAdminPayout, summarizeBatchConfirm } from "../lib/adminPayout.js";
import { ADMIN_SUBMISSION_LIST_SELECT, mapAdminSubmission } from "../lib/adminSubmission.js";
import { ADMIN_USER_LIST_COLUMNS, mapAdminUser } from "../lib/adminUser.js";
import {
  ADMIN_AD_BOOKING_LIST_SELECT,
  buildAdminFulfillmentPendingQueue,
  mapAdminAdBooking,
  mapAdminAddonFulfillmentResponse,
  parseAddonFulfillmentMap,
  type AdminAdBookingRow,
} from "../lib/adminAd.js";
import { AD_ADDON_CATALOG, type AdAddonId } from "../lib/adAddons.js";
import { safeOnChainVerifyError } from "../lib/clientSafeErrors.js";
import { bountyDraftFromStoredCampaign, validateBountyCampaign } from "../services/campaignComplianceGuard.js";
import adminEarlyAdoptersRouter from "./adminEarlyAdopters.js";
import adminCallersRouter from "./adminCallers.js";

const router = Router();
router.use("/early-adopters", adminEarlyAdoptersRouter);
// Admin auth is SIWS (x-admin-* headers) only. Bearer tokens are ignored and must not grant access.
router.use(requireAdmin);
router.use("/callers", adminCallersRouter);

const listLimit = z.coerce.number().int().min(1).max(100).default(50);

router.get("/payouts", async (req, res, next) => {
  try {
    const query = parseBody(
      z.object({
        status: z.enum(["queued", "paid", "rejected"]).default("queued"),
        limit: listLimit,
      }),
      { status: req.query.status ?? "queued", limit: Number(req.query.limit ?? 50) },
    );
    const rows = await supabase
      .from("payout_requests")
      .select(ADMIN_PAYOUT_LIST_SELECT)
      .eq("status", query.status)
      .order("created_at", { ascending: false })
      .limit(query.limit ?? 50);
    if (rows.error) throwDb(rows.error, "list payout requests");
    const payouts = (rows.data ?? []).map((row) =>
      mapAdminPayout(row as Record<string, unknown> & { id: string; user_id: string; request_type: string; status: string }),
    );
    await logAdminAction(req, "payouts.list", "payout_request", "list", {
      status: query.status,
      limit: query.limit,
      count: payouts.length,
    });
    res.json({ ok: true, status: query.status, payouts });
  } catch (error) {
    next(error);
  }
});

router.get("/submissions", async (req, res, next) => {
  try {
    const query = parseBody(
      z.object({
        limit: listLimit,
        status: z.enum(["verified", "rejected"]).optional(),
        flagged: z
          .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
          .optional(),
      }),
      {
        limit: Number(req.query.limit ?? 50),
        status: req.query.status,
        flagged: req.query.flagged,
      },
    );
    let request = supabase
      .from("submissions")
      .select(ADMIN_SUBMISSION_LIST_SELECT)
      .order("created_at", { ascending: false })
      .limit(query.limit ?? 50);
    if (query.status) request = request.eq("status", query.status);
    if (query.flagged === "true" || query.flagged === "1") {
      request = request.eq("flagged_by_creator", true);
    }
    const rows = await request;
    if (rows.error) throwDb(rows.error, "list submissions");
    const submissions = (rows.data ?? []).map((row) =>
      mapAdminSubmission(row as Parameters<typeof mapAdminSubmission>[0]),
    );
    await logAdminAction(req, "submissions.list", "submission", "list", {
      limit: query.limit,
      status: query.status ?? null,
      flagged: query.flagged ?? null,
      count: submissions.length,
    });
    res.json({ ok: true, submissions });
  } catch (error) {
    next(error);
  }
});

router.get("/users", async (req, res, next) => {
  try {
    const query = parseBody(
      z.object({
        q: z.string().trim().max(64).optional(),
        limit: listLimit,
      }),
      { q: req.query.q, limit: Number(req.query.limit ?? 50) },
    );
    let request = supabase
      .from("profiles")
      .select(ADMIN_USER_LIST_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(query.limit ?? 50);
    if (query.q) {
      const term = query.q.replace(/[%(),]/g, "");
      if (term) request = request.or(`x_username.ilike.%${term}%,wallet_address.ilike.%${term}%`);
    }
    const rows = await request;
    if (rows.error) throwDb(rows.error, "list users");
    await logAdminAction(req, "users.list", "profile", "list", {
      q: query.q ?? null,
      limit: query.limit,
      count: rows.data?.length ?? 0,
    });
    const users = (rows.data ?? []).map((row) => mapAdminUser(row as Parameters<typeof mapAdminUser>[0]));
    // Cherry accounts: mark them and whether their X profile link is locked, for the support unlock button.
    const ids = users.map((u) => u.profileId);
    const cherryInfo = new Map<string, { cherryXHandle: string | null; cherryXLocked: boolean }>();
    if (ids.length > 0) {
      const cherryRows = await supabase.from("profiles").select("id, cherry_id").in("id", ids).not("cherry_id", "is", null);
      if (!cherryRows.error) {
        for (const row of (cherryRows.data ?? []) as { id: string }[]) cherryInfo.set(row.id, { cherryXHandle: null, cherryXLocked: false });
        for (const id of cherryInfo.keys()) {
          const review = await loadCherryXReview(supabase, id).catch(() => null);
          cherryInfo.set(id, {
            cherryXHandle: review?.x_handle ?? null,
            cherryXLocked: Boolean(review && (review.status === "approved" || review.bio_verified_at)),
          });
        }
      }
    }
    res.json({
      ok: true,
      users: users.map((u) => {
        const info = cherryInfo.get(u.profileId);
        return info ? { ...u, cherryAccount: true, ...info } : { ...u, cherryAccount: false };
      }),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/campaigns", async (req, res, next) => {
  try {
    const query = parseBody(
      z.object({
        status: z.string().trim().max(32).optional(),
        limit: listLimit,
      }),
      { status: req.query.status, limit: Number(req.query.limit ?? 50) },
    );
    let request = supabase
      .from("campaigns")
      .select(ADMIN_CAMPAIGN_LIST_SELECT)
      .order("created_at", { ascending: false })
      .limit(query.limit ?? 50);
    if (query.status) request = request.eq("status", query.status);
    const rows = await request;
    if (rows.error) throwDb(rows.error, "list campaigns");
    let campaigns = (rows.data ?? []).map((row) =>
      mapAdminCampaign(row as Record<string, unknown> & { id: string; founder_id: string; status: string }),
    );
    if (query.status === "pending_admin_review") {
      campaigns = sortCampaignsForAdminReview(campaigns);
    }
    await logAdminAction(req, "campaigns.list", "campaign", "list", {
      status: query.status ?? null,
      limit: query.limit,
      count: campaigns.length,
    });
    res.json({ ok: true, campaigns });
  } catch (error) {
    next(error);
  }
});

type PayoutRequest = {
  id: string;
  status: string;
  request_type: string;
  net_amount_usdc: number | string;
  destination_wallet: string | null;
  payout_tx_hash: string | null;
};

const payoutTxHash = z.string().trim().regex(/^[1-9A-HJ-NP-Za-km-z]{64,128}$/);

router.post("/payouts/confirm", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        requestIds: z.array(z.string().uuid()).min(1).max(50),
        payoutTxHash,
      }),
      req.body,
    );
    const requestIds = [...new Set(body.requestIds)];
    if (requestIds.length !== body.requestIds.length) throw new HttpError(400, "Invalid request");

    const loaded = await supabase
      .from("payout_requests")
      .select("id, status, request_type, net_amount_usdc, destination_wallet, payout_tx_hash")
      .in("id", requestIds);
    if (loaded.error) throwDb(loaded.error, "load payout requests");
    const requests = (loaded.data ?? []) as PayoutRequest[];
    if (requests.length !== requestIds.length) throw new HttpError(404, "One or more payout requests were not found");

    if (requests.every((request) => request.status === "paid" && request.payout_tx_hash === body.payoutTxHash)) {
      res.json({ ok: true, status: "paid", payoutTxHash: body.payoutTxHash, count: requests.length });
      return;
    }
    if (requests.some((request) => request.status !== "queued")) {
      throw new HttpError(409, "Every payout request must be queued");
    }

    const expectedTransfers = requests.map((request) => {
      if (!request.destination_wallet) throw new HttpError(409, "A payout request has no destination wallet");
      return { destinationWallet: request.destination_wallet, netAmountUsdc: asUsdc(request.net_amount_usdc) };
    });
    const transfer = await verifyBatchPayoutTx(body.payoutTxHash, expectedTransfers);
    if (!transfer.verified) {
      throw new HttpError(
        400,
        safeOnChainVerifyError(transfer.error, "Payout transaction could not be verified"),
      );
    }

    const confirmed = await supabase.rpc("confirm_payout_batch", {
      p_ids: requestIds,
      p_tx: body.payoutTxHash,
    });
    if (confirmed.error) throwDb(confirmed.error, "confirm payouts");

    await logAdminActionOrThrow(req, "payouts.confirm", "payout_request", requestIds.join(","), {
      payoutTxHash: body.payoutTxHash,
      count: confirmed.data,
    });

    res.json({
      ok: true,
      status: "paid",
      payoutTxHash: body.payoutTxHash,
      count: confirmed.data,
      requestIds,
      message: "Payouts marked paid after on-chain verification from escrow.",
    });
  } catch (error) {
    next(error);
  }
});

/** Preview batch totals before sending USDC from escrow (same ids as confirm). */
router.post("/payouts/batch-preview", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        requestIds: z.array(z.string().uuid()).min(1).max(50),
      }),
      req.body,
    );
    const requestIds = [...new Set(body.requestIds)];
    const loaded = await supabase
      .from("payout_requests")
      .select(ADMIN_PAYOUT_LIST_SELECT)
      .in("id", requestIds);
    if (loaded.error) throwDb(loaded.error, "preview payout batch");
    const payouts = (loaded.data ?? []).map((row) =>
      mapAdminPayout(row as Record<string, unknown> & { id: string; user_id: string; request_type: string; status: string }),
    );
    if (payouts.length !== requestIds.length) throw new HttpError(404, "One or more payout requests were not found");
    if (payouts.some((p) => p.status !== "queued")) {
      throw new HttpError(409, "Every payout request must be queued");
    }
    if (payouts.some((p) => !p.destinationWallet)) {
      throw new HttpError(409, "A payout request has no destination wallet");
    }
    res.json({ ok: true, ...summarizeBatchConfirm(payouts), requestIds });
  } catch (error) {
    next(error);
  }
});

router.post("/payouts/reject", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        requestId: z.string().uuid(),
        rejectionReason: z.string().trim().min(1).max(500),
        refundBalance: z.boolean(),
      }),
      req.body,
    );

    const rejected = await supabase.rpc("reject_payout_request", {
      p_request_id: body.requestId,
      p_reason: body.rejectionReason,
      p_refund: body.refundBalance,
    });
    if (rejected.error) throwDb(rejected.error, "reject payout");

    await logAdminActionOrThrow(req, "payouts.reject", "payout_request", body.requestId, {
      refundBalance: body.refundBalance,
      rejectionReason: body.rejectionReason,
    });

    res.json({
      ok: true,
      payoutRequestId: body.requestId,
      status: "rejected",
      refundBalance: body.refundBalance,
      result: rejected.data,
      message: body.refundBalance
        ? "Rejected and balance/campaign budget restored per request type."
        : "Rejected without refunding balance.",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/submissions/override", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        submissionId: z.string().uuid(),
        decision: z.enum(["approve", "reject_strike"]),
        reason: z.string().trim().min(1).max(500),
      }),
      req.body,
    );

    const submission = await supabase
      .from("submissions")
      .select("campaign_id")
      .eq("id", body.submissionId)
      .maybeSingle();
    if (submission.error) throwDb(submission.error, "load submission");
    if (!submission.data) throw new HttpError(404, "Submission not found");

    const campaign = await supabase
      .from("campaigns")
      .select("base_rates")
      .eq("id", submission.data.campaign_id as string)
      .maybeSingle();
    if (campaign.error) throwDb(campaign.error, "load submission campaign");
    const rates = (campaign.data?.base_rates ?? {}) as Record<string, number>;
    const positives = Object.values(rates).map(Number).filter((rate) => Number.isFinite(rate) && rate > 0);
    const minRate = positives.length ? asUsdc(Math.min(...positives)) : 0;
    const vestsAt = new Date(Date.now() + VESTING_HOURS * 60 * 60 * 1000).toISOString();

    const updated = await supabase.rpc("override_submission", {
      p_submission_id: body.submissionId,
      p_decision: body.decision,
      p_reason: body.reason,
      p_vests_at: vestsAt,
      p_min_rate: minRate,
    });
    if (updated.error) throwDb(updated.error, "override submission");

    await logAdminActionOrThrow(req, "submissions.override", "submission", body.submissionId, {
      decision: body.decision,
      reason: body.reason,
    });

    res.json({
      ok: true,
      submissionId: body.submissionId,
      decision: body.decision,
      result: updated.data,
      message:
        body.decision === "approve"
          ? "Submission verified; payout enters vesting window."
          : "Submission rejected and raider strike applied per policy.",
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/admin/users/cherry-x-unlock { userId }
 * Support unlock of a Cherry user's locked X profile link, so they can paste a new one.
 * Cherry accounts only; same admin auth as the other user actions; logged to admin_audit_logs.
 */
router.post("/users/cherry-x-unlock", async (req, res, next) => {
  try {
    const body = parseBody(z.object({ userId: z.string().uuid() }), req.body);
    const result = await adminUnlockCherryXLink(supabase, body.userId);
    await logAdminActionOrThrow(req, "users.cherry_x_unlock", "profile", body.userId, result);
    res.json({
      ok: true,
      profileId: body.userId,
      ...result,
      message: "X profile link unlocked. The user can paste a new X profile link and verify it with a new bio code.",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/users/moderate", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        userId: z.string().uuid(),
        action: z.enum(["add_strike", "reset_strikes", "ban", "unban"]),
      }),
      req.body,
    );
    const moderated = await supabase.rpc("moderate_user", {
      p_user_id: body.userId,
      p_action: body.action,
    });
    if (moderated.error) throwDb(moderated.error, "moderate user");

    await logAdminActionOrThrow(req, "users.moderate", "profile", body.userId, { action: body.action });

    const profileJson = moderated.data as { id?: string; strikes?: number; is_banned?: boolean } | null;
    res.json({
      ok: true,
      action: body.action,
      profile: profileJson
        ? {
            profileId: profileJson.id ?? body.userId,
            strikes: profileJson.strikes ?? 0,
            isBanned: profileJson.is_banned === true,
          }
        : moderated.data,
      message: `User moderation action ${body.action} applied.`,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/campaigns/compliance-review", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        campaignId: z.string().uuid(),
        decision: z.enum(["approve", "reject"]),
        reason: z.string().trim().max(500).optional(),
      }),
      req.body,
    );
    if (body.decision === "reject" && !body.reason?.trim()) {
      throw new HttpError(400, "Rejection reason is required");
    }

    const loaded = await supabase
      .from("campaigns")
      .select(
        "id, status, project_name, project_brief, brief, deliverable_requirements, base_rates, requires_x_post, disclosure_required, total_budget_usdc",
      )
      .eq("id", body.campaignId)
      .maybeSingle();
    if (loaded.error) throwDb(loaded.error, "load campaign for compliance review");
    if (!loaded.data) throw new HttpError(404, "Campaign not found");
    if (loaded.data.status !== "pending_admin_review") {
      throw new HttpError(409, "Campaign is not awaiting admin compliance review");
    }

    if (body.decision === "approve") {
      await validateBountyCampaign(bountyDraftFromStoredCampaign(loaded.data as Record<string, unknown> & { project_name: string }));
      const { data, error } = await supabase
        .from("campaigns")
        .update({
          status: "awaiting_deposit",
          admin_compliance_reviewed_at: new Date().toISOString(),
          admin_compliance_rejection_reason: null,
        })
        .eq("id", body.campaignId)
        .eq("status", "pending_admin_review")
        .select("id, status, admin_compliance_reviewed_at")
        .maybeSingle();
      if (error) throwDb(error, "approve campaign compliance");
      if (!data) throw new HttpError(409, "Campaign could not be approved");

      await logAdminActionOrThrow(req, "campaigns.compliance_approve", "campaign", body.campaignId, {
        totalBudgetUsdc: loaded.data.total_budget_usdc,
      });
      res.json({
        ok: true,
        decision: "approve",
        campaignId: body.campaignId,
        campaign: {
          campaignId: data.id,
          status: data.status,
          adminComplianceReviewedAt: data.admin_compliance_reviewed_at,
        },
        message: "Founder can deposit USDC (status awaiting_deposit).",
      });
      return;
    }

    const { data, error } = await supabase
      .from("campaigns")
      .update({
        status: "hidden",
        admin_compliance_rejection_reason: body.reason!.trim(),
      })
      .eq("id", body.campaignId)
      .eq("status", "pending_admin_review")
      .select("id, status, admin_compliance_rejection_reason")
      .maybeSingle();
    if (error) throwDb(error, "reject campaign compliance");
    if (!data) throw new HttpError(409, "Campaign could not be rejected");

    await logAdminActionOrThrow(req, "campaigns.compliance_reject", "campaign", body.campaignId, {
      reason: body.reason,
    });
    res.json({
      ok: true,
      decision: "reject",
      campaignId: body.campaignId,
      campaign: {
        campaignId: data.id,
        status: data.status,
        adminComplianceRejectionReason: data.admin_compliance_rejection_reason,
      },
      message: "Pool hidden; founder sees rejection reason via notifications.",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/campaigns/broadcast-funded", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        campaignId: z.string().uuid().optional(),
      }),
      req.body ?? {},
    );

    let campaignId = body.campaignId;
    if (!campaignId) {
      const latest = await supabase
        .from("campaigns")
        .select("id")
        .eq("status", "active")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latest.error) throwDb(latest.error, "find active campaign for broadcast");
      if (!latest.data?.id) throw new HttpError(404, "No active campaign found");
      campaignId = latest.data.id as string;
    }

    const result = await resendCampaignFundedBroadcast(campaignId);
    await logAdminActionOrThrow(req, "campaigns.broadcast_funded", "campaign", campaignId, {
      telegramOk: result.telegramOk,
    });

    if (!result.ok) throw new HttpError(404, result.message);
    if (!result.telegramOk) throw new HttpError(503, result.message);

    res.json({
      ok: true,
      campaignId,
      telegramOk: result.telegramOk,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/campaigns/status", async (req, res, next) => {
  try {
    const body = parseBody(
      z.object({
        campaignId: z.string().uuid(),
        status: z.enum(["active", "paused", "hidden"]),
      }),
      req.body,
    );
    const { data, error } = await supabase
      .from("campaigns")
      .update({ status: body.status })
      .eq("id", body.campaignId)
      .select("id, status")
      .maybeSingle();
    if (error) throwDb(error, "set campaign status");
    if (!data) throw new HttpError(404, "Campaign not found");

    await logAdminActionOrThrow(req, "campaigns.status", "campaign", body.campaignId, { status: body.status });

    res.json({
      ok: true,
      campaignId: data.id,
      status: data.status,
      campaign: { campaignId: data.id, status: data.status },
      message: `Campaign status set to ${body.status}.`,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/ads/bookings", async (req, res, next) => {
  try {
    const query = parseBody(
      z.object({
        status: z.enum(["active", "queued", "scheduled", "reserved", "all"]).default("all"),
        limit: listLimit,
      }),
      { status: req.query.status ?? "all", limit: Number(req.query.limit ?? 50) },
    );
    let request = supabase
      .from("ad_banner_bookings")
      .select(ADMIN_AD_BOOKING_LIST_SELECT)
      .order("created_at", { ascending: false })
      .limit(query.limit ?? 50);
    if (query.status === "all") {
      request = request.in("status", ["active", "queued", "scheduled", "reserved"]);
    } else {
      request = request.eq("status", query.status);
    }
    const rows = await request;
    if (rows.error) throwDb(rows.error, "list ad bookings");
    const bookings = (rows.data ?? []).map((row) => mapAdminAdBooking(row as AdminAdBookingRow));
    res.json({ ok: true, bookings });
  } catch (error) {
    next(error);
  }
});

router.get("/ads/fulfillment", async (_req, res, next) => {
  try {
    const rows = await supabase
      .from("ad_banner_bookings")
      .select(ADMIN_AD_BOOKING_LIST_SELECT)
      .in("status", ["active", "queued", "scheduled"])
      .not("addons", "eq", "[]")
      .order("created_at", { ascending: false })
      .limit(50);
    if (rows.error) throwDb(rows.error, "load ad fulfillment queue");

    const bookings = (rows.data ?? []).map((row) => mapAdminAdBooking(row as AdminAdBookingRow));
    const pending = buildAdminFulfillmentPendingQueue(bookings);

    res.json({ ok: true, pending, bookings });
  } catch (error) {
    next(error);
  }
});

router.patch("/ads/:id/fulfillment", async (req, res, next) => {
  try {
    const id = parseParams(z.string().uuid(), req.params.id);
    const body = parseBody(
      z.object({
        addonId: z.enum(["telegram_channel_boost", "x_channel_boost", "telegram_pin", "x_pin"]),
        status: z.enum(["completed", "skipped"]),
      }),
      req.body,
    );

    const row = await supabase
      .from("ad_banner_bookings")
      .select("id, addon_fulfillment")
      .eq("id", id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load ad fulfillment");
    if (!row.data) throw new HttpError(404, "Ad banner not found");

    const map =
      row.data.addon_fulfillment && typeof row.data.addon_fulfillment === "object"
        ? { ...(row.data.addon_fulfillment as Record<string, string>) }
        : {};
    map[body.addonId] = body.status;

    const saved = await supabase
      .from("ad_banner_bookings")
      .update({ addon_fulfillment: map })
      .eq("id", id)
      .select("id, addon_fulfillment")
      .maybeSingle();
    if (saved.error) throwDb(saved.error, "save ad fulfillment");

    await logAdminActionOrThrow(req, "ads.addon_fulfillment", "ad_banner", id, body);

    const fulfillmentMap = parseAddonFulfillmentMap(saved.data?.addon_fulfillment);
    const catalog = AD_ADDON_CATALOG[body.addonId as AdAddonId];

    const fulfillmentPayload = mapAdminAddonFulfillmentResponse(id, fulfillmentMap);
    res.json({
      ok: true,
      addonId: body.addonId,
      fulfillmentStatus: body.status,
      ...fulfillmentPayload,
      message:
        body.status === "completed"
          ? `Marked ${catalog.label} as completed.`
          : `Skipped ${catalog.label} fulfillment.`,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/ads/:id/takedown", async (req, res, next) => {
  try {
    const id = parseParams(z.string().uuid(), req.params.id);
    const existing = await supabase
      .from("ad_banner_bookings")
      .select("id, status, starts_at, ends_at")
      .eq("id", id)
      .maybeSingle();
    if (existing.error) throwDb(existing.error, "load ad");
    if (!existing.data) throw new HttpError(404, "Ad banner not found");
    if (existing.data.status === "refunded" || existing.data.status === "completed" || existing.data.status === "expired") {
      throw new HttpError(409, "Ad banner is already inactive");
    }

    const now = new Date();
    const refunded = await supabase
      .from("ad_banner_bookings")
      .update({ status: "refunded", ends_at: now.toISOString() })
      .eq("id", id)
      .in("status", ["active", "queued", "reserved"])
      .select("id, status")
      .maybeSingle();
    if (refunded.error) throwDb(refunded.error, "refund ad");
    if (!refunded.data) throw new HttpError(409, "Ad banner changed before takedown");

    const promoted: { id: string; status: string; starts_at: string; ends_at: string }[] = [];
    if (existing.data.status === "active") {
      for (let step = 0; step < AD_VISIBLE_SLOT_COUNT; step += 1) {
        const activeCount = await supabase
          .from("ad_banner_bookings")
          .select("id", { count: "exact", head: true })
          .eq("status", "active");
        if (activeCount.error) throwDb(activeCount.error, "count active ads");
        if ((activeCount.count ?? 0) >= AD_VISIBLE_SLOT_COUNT) break;

        const next = await supabase
          .from("ad_banner_bookings")
          .select("id, starts_at, ends_at")
          .eq("status", "queued")
          .order("starts_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (next.error) throwDb(next.error, "load next ad");
        if (!next.data) break;

        const startsAt = Date.parse(next.data.starts_at as string);
        const endsAt = Date.parse(next.data.ends_at as string);
        const keepWindow = startsAt <= now.getTime() && endsAt > now.getTime();
        const window = keepWindow
          ? { starts_at: next.data.starts_at as string, ends_at: next.data.ends_at as string }
          : {
              starts_at: now.toISOString(),
              ends_at: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
            };
        const update = await supabase
          .from("ad_banner_bookings")
          .update({ status: "active", ...window })
          .eq("id", next.data.id as string)
          .eq("status", "queued")
          .select("id, status, starts_at, ends_at")
          .maybeSingle();
        if (update.error) throwDb(update.error, "promote ad");
        if (update.data) promoted.push(update.data);
      }
    }

    await logAdminActionOrThrow(req, "ads.takedown", "ad_banner", id, {
      previousStatus: existing.data.status,
      promoted: promoted.map((row) => row.id),
    });

    res.json({
      ok: true,
      bookingId: id,
      previousStatus: existing.data.status,
      refunded: {
        bookingId: refunded.data.id,
        status: refunded.data.status,
      },
      promoted: promoted.map((row) => ({
        bookingId: row.id,
        status: row.status,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
      })),
      message: "Banner taken down (refunded). Queue promoted if a slot opened.",
    });
  } catch (error) {
    next(error);
  }
});

const isoDateTime = z.string().datetime();
const burnTx = z.string().trim().regex(/^[1-9A-HJ-NP-Za-km-z]{64,128}$/);

const rhivePeriodQuery = z
  .object({
    periodStart: isoDateTime,
    periodEnd: isoDateTime,
  })
  .refine((value) => Date.parse(value.periodEnd) > Date.parse(value.periodStart), {
    message: "periodEnd must be after periodStart",
    path: ["periodEnd"],
  });

router.get("/rhive/revenue-summary", async (req, res, next) => {
  try {
    const query = parseBody(rhivePeriodQuery, {
      periodStart: String(req.query.periodStart ?? ""),
      periodEnd: String(req.query.periodEnd ?? ""),
    });
    const breakdown = await raidhiveRevenueBreakdown(query.periodStart, query.periodEnd);
    res.json({
      ok: true,
      periodStart: query.periodStart,
      periodEnd: query.periodEnd,
      ...breakdown,
      notes:
        "Sums platform + boost fees on campaigns created in range (excludes awaiting_deposit) and ad banner price_usdc on active/queued/completed bookings created in range.",
    });
  } catch (error) {
    next(error);
  }
});

router.get("/rhive/buyback-receipts", async (req, res, next) => {
  try {
    const pendingRaw = req.query.pendingTelegram;
    const pendingTelegram =
      pendingRaw === "true" ? true : pendingRaw === "false" ? false : undefined;
    const query = parseBody(
      z.object({
        pendingTelegram: z.boolean().optional(),
        limit: listLimit,
      }),
      {
        pendingTelegram,
        limit: Number(req.query.limit ?? 50),
      },
    );
    let request = supabase
      .from("rhive_buyback_receipts")
      .select(ADMIN_BUYBACK_RECEIPT_LIST_COLUMNS)
      .order("period_end", { ascending: false })
      .limit(query.limit ?? 50);
    if (query.pendingTelegram === true) request = request.is("telegram_sent_at", null);
    if (query.pendingTelegram === false) request = request.not("telegram_sent_at", "is", null);
    const rows = await request;
    if (rows.error) throwDb(rows.error, "list buyback receipts");
    const receipts = (rows.data ?? []).map((row) => mapAdminBuybackReceipt(row as BuybackReceiptRow));
    res.json({ ok: true, receipts });
  } catch (error) {
    next(error);
  }
});

router.post("/rhive/buyback-receipt", async (req, res, next) => {
  try {
    const body = parseBody(
      z
        .object({
          periodStart: isoDateTime,
          periodEnd: isoDateTime,
          raidhiveRevenueUsdc: z.coerce.number().nonnegative(),
          rhiveBoughtBack: z.coerce.number().nonnegative(),
          rhiveBurned: z.coerce.number().nonnegative(),
          burnTxSignature: burnTx,
          broadcastNow: z.boolean().optional().default(false),
        })
        .refine((value) => Date.parse(value.periodEnd) > Date.parse(value.periodStart), {
          message: "periodEnd must be after periodStart",
          path: ["periodEnd"],
        }),
      req.body,
    );
    const id = await createBuybackReceipt({
      periodStart: body.periodStart,
      periodEnd: body.periodEnd,
      raidhiveRevenueUsdc: body.raidhiveRevenueUsdc,
      rhiveBoughtBack: body.rhiveBoughtBack,
      rhiveBurned: body.rhiveBurned,
      burnTxSignature: body.burnTxSignature,
    });
    let telegramSent = false;
    if (body.broadcastNow) {
      telegramSent = await broadcastBuybackReceipt(id);
    }
    await logAdminAction(req, "rhive.buyback_receipt", "rhive_buyback_receipt", id, {
      broadcastNow: body.broadcastNow,
      telegramSent,
    });
    const row = await loadBuybackReceiptById(id);
    const receipt = row ? mapAdminBuybackReceipt(row as BuybackReceiptRow) : { receiptId: id };
    res.status(201).json({
      ok: true,
      receiptId: id,
      telegramSent,
      receipt,
      message: telegramSent
        ? "Receipt saved and posted to Telegram."
        : "Receipt saved. Broadcast when ready or wait for Sunday cron.",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/rhive/buyback-receipt/:id/broadcast", async (req, res, next) => {
  try {
    const id = parseParams(z.string().uuid(), req.params.id);
    const telegramSent = await broadcastBuybackReceipt(id);
    await logAdminAction(req, "rhive.buyback_broadcast", "rhive_buyback_receipt", id, { telegramSent });
    const row = await loadBuybackReceiptById(id);
    res.json({
      ok: true,
      receiptId: id,
      telegramSent,
      receipt: row ? mapAdminBuybackReceipt(row as BuybackReceiptRow) : null,
      message: telegramSent
        ? "Buyback post sent to the RaidHive Telegram channel."
        : "Broadcast failed or receipt missing — check TELEGRAM_BOT_TOKEN and channel admin.",
    });
  } catch (error) {
    next(error);
  }
});

export default router;