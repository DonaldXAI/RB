import { Router } from "express";
import { z } from "zod";
import {
  asUsdc,
  config,
  HttpError,
  parseBody,
  parseParams,
  supabase,
  throwDb,
} from "../config.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import {
  eaApplyLimiter,
  eaMessageLimiter,
  eaOAuthCallbackLimiter,
  eaOAuthStartLimiter,
} from "../middleware/rateLimits.js";
import { assertSafeReportUrls } from "../lib/earlyAdopters/safeReportUrl.js";
import { EA_CHECKLIST_PRESETS, EA_DEVICES, EA_INVITES_PER_CYCLE, EA_MAX_ACTIVE_ACCEPTS_TESTER, EA_MAX_PENDING_INVITES_FOUNDER, EA_MESSAGE_MAX_CHARS, EA_NICHES, EA_REPORT_MIN_CHARS, EA_SAMPLE_FEEDBACK_MIN } from "../lib/earlyAdopters/constants.js";
import { assertNoOffPlatformContact } from "../lib/earlyAdopters/contactBlock.js";
import { earlyAdoptersConfig } from "../lib/earlyAdopters/config.js";
import { mapPublicTesterCard } from "../lib/earlyAdopters/directoryMap.js";
import { founderGateSnapshot, subscriptionAccess } from "../lib/earlyAdopters/founderGate.js";
import { buildOAuthStart, exchangeOAuthCallback } from "../services/earlyAdoptersOAuth.js";
import {
  assertEarlyAdopterRhiveApplyMinimum,
  loadEarlyAdopterRhiveApplySnapshot,
} from "../lib/earlyAdopters/rhiveApply.js";
import {
  assessWalletForEarlyAdopters,
} from "../services/earlyAdoptersWallet.js";
import {
  confirmSubscriptionPayment,
  createSubscriptionIntent,
  subscriptionQuoteAmountUsdc,
} from "../services/earlyAdoptersSubscription.js";
import {
  confirmBetaBalanceDeposit,
  createBetaBalanceDepositIntent,
  EA_MIN_REWARD_USDC,
  getBetaBalance,
  releaseInviteReserve,
  reserveInviteReward,
} from "../services/earlyAdoptersBetaBalance.js";
import { cherryEaIdentity, cherryEaStatus, isCherryUser, EA_FOLLOWERS_MESSAGE } from "../services/cherryEaIdentity.js";

const router = Router();
const InviteId = z.string().uuid();

const nicheEnum = z.enum(EA_NICHES as unknown as [string, ...string[]]);
const deviceEnum = z.enum(EA_DEVICES as unknown as [string, ...string[]]);

async function assertNotBanned(userId: string) {
  const row = await supabase.from("profiles").select("is_banned").eq("id", userId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile");
  if (row.data?.is_banned) throw new HttpError(403, "Account suspended");
}

async function loadTesterProfile(userId: string) {
  const row = await supabase.from("ea_tester_profiles").select("*").eq("user_id", userId).maybeSingle();
  if (row.error) throwDb(row.error, "load ea tester");
  return row.data;
}

async function requireApprovedTester(userId: string) {
  const prof = await loadTesterProfile(userId);
  if (!prof) throw new HttpError(403, "Early Adopter profile not found");
  return prof;
}

router.get("/config", (_req, res) => {
  const ea = earlyAdoptersConfig();
  res.json({
    ok: true,
    rewardsEnabled: ea.rewardsEnabled,
    oauthConfigured: ea.oauthConfigured,
    subUsdc: { standard: ea.subStandardUsdc, discounted: ea.subDiscountedUsdc },
    rhiveDiscount: config.rhiveTiersEnabled,
    rhiveApplyMinUsd: config.rhiveTiersEnabled ? config.RHIVE_EA_APPLY_MIN_USD : null,
    rhivePriorityReviewUsd: config.rhiveTiersEnabled ? config.RHIVE_EA_PRIORITY_USD : null,
    reputationOnly: !ea.rewardsEnabled,
    betaRewardsWalletConfigured: ea.betaRewardsWalletConfigured,
    ...(ea.betaRewardsWalletConfigured && config.EA_BETA_REWARDS_WALLET_ADDRESS
      ? { betaRewardsWallet: config.EA_BETA_REWARDS_WALLET_ADDRESS }
      : {}),
  });
});

router.get("/founder/gate", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    await assertNotBanned(user.id);
    const gate = await founderGateSnapshot(user.id);
    const availableCount = await supabase
      .from("ea_tester_profiles")
      .select("user_id", { count: "exact", head: true })
      .eq("is_available", true);
    if (availableCount.error) throwDb(availableCount.error, "count testers");
    res.json({
      ok: true,
      ...gate,
      availableTesterCount: availableCount.count ?? 0,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/subscription/quote", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const wallet = await supabase.from("profiles").select("wallet_address").eq("id", user.id).maybeSingle();
    if (wallet.error) throwDb(wallet.error, "load wallet");
    const quote = await subscriptionQuoteAmountUsdc(user.id, wallet.data?.wallet_address as string | null);
    res.json({ ok: true, ...quote });
  } catch (error) {
    next(error);
  }
});

router.post("/subscription/intent", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const gate = await founderGateSnapshot(user.id);
    if (!gate.qualified) throw new HttpError(403, "Complete the qualifying bounty gate first");
    const wallet = await supabase.from("profiles").select("wallet_address").eq("id", user.id).maybeSingle();
    if (wallet.error) throwDb(wallet.error, "load wallet");
    const intent = await createSubscriptionIntent(user.id, wallet.data?.wallet_address as string | null);
    res.json({ ok: true, ...intent });
  } catch (error) {
    next(error);
  }
});

router.get("/founder/beta-balance", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const bal = await getBetaBalance(user.id);
    const ea = earlyAdoptersConfig();
    res.json({
      ok: true,
      rewardsEnabled: ea.rewardsEnabled,
      betaRewardsWalletConfigured: ea.betaRewardsWalletConfigured,
      minRewardUsdc: EA_MIN_REWARD_USDC,
      ...bal,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/founder/beta-balance/deposit-intent", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    if (!earlyAdoptersConfig().rewardsEnabled) throw new HttpError(503, "USDC rewards are not enabled");
    const body = parseBody(z.object({ amountUsdc: z.coerce.number().positive() }).strict(), req.body);
    const intent = await createBetaBalanceDepositIntent(user.id, body.amountUsdc);
    res.json({ ok: true, ...intent });
  } catch (error) {
    next(error);
  }
});

router.post("/founder/beta-balance/confirm", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(z.object({ publicRef: z.string().min(1), txSignature: z.string().min(32) }).strict(), req.body);
    const result = await confirmBetaBalanceDeposit({
      founderId: user.id,
      publicRef: body.publicRef,
      txSignature: body.txSignature,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/subscription/confirm", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(z.object({ publicRef: z.string().min(1), txSignature: z.string().min(32) }).strict(), req.body);
    const result = await confirmSubscriptionPayment({
      founderId: user.id,
      publicRef: body.publicRef,
      txSignature: body.txSignature,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get("/oauth/x/start", requireUser, eaOAuthStartLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    await assertNotBanned(user.id);
    const { url, state } = buildOAuthStart(user.id);
    res.json({ ok: true, authorizationUrl: url, state });
  } catch (error) {
    next(error);
  }
});

router.get("/oauth/x/callback", eaOAuthCallbackLimiter, async (req, res, next) => {
  try {
    const query = parseBody(
      z.object({ code: z.string().min(1), state: z.string().min(1) }),
      { code: String(req.query.code ?? ""), state: String(req.query.state ?? "") },
    );
    const result = await exchangeOAuthCallback(query.code, query.state);
    res.json({ ok: true, xConnected: true, followers: result.followers });
  } catch (error) {
    next(error);
  }
});

router.post("/apply", requireUser, eaApplyLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    await assertNotBanned(user.id);
    const body = parseBody(
      z
        .object({
          niches: z.array(nicheEnum).min(1).max(3),
          devices: z.array(deviceEnum).min(1),
          sampleFeedback: z.string().trim().min(EA_SAMPLE_FEEDBACK_MIN),
          optionalSocialUrl: z.string().url().optional(),
        })
        .strict(),
      req.body,
    );

    const existing = await supabase.from("ea_applications").select("status, reapply_after").eq("user_id", user.id).maybeSingle();
    if (existing.error) throwDb(existing.error, "load ea application");
    if (existing.data?.status === "approved") throw new HttpError(409, "Already an Early Adopter");
    if (existing.data?.status === "pending") throw new HttpError(409, "Application already pending review");
    if (existing.data?.status === "rejected" && existing.data.reapply_after) {
      if (Date.parse(existing.data.reapply_after as string) > Date.now()) {
        throw new HttpError(403, "Reapply later");
      }
    }

    const oauth = await supabase.from("ea_oauth_tokens").select("x_user_id, x_username, x_followers").eq("user_id", user.id).maybeSingle();
    if (oauth.error) throwDb(oauth.error, "load ea oauth");
    // Cherry accounts have no X login: the pasted X profile link stands in for Connect X. The application stays pending review.
    const cherryX = oauth.data ? null : await cherryEaIdentity(supabase, user.id);
    if (!oauth.data && !cherryX) throw new HttpError(400, "Connect X via OAuth first");
    // Cherry: a bio-code-proven X account stands in for Connect X, but only once it meets the same 500-follower rule.
    if (cherryX && !cherryX.ready) {
      if (cherryX.followersTooLow) throw new HttpError(403, EA_FOLLOWERS_MESSAGE);
      throw new HttpError(503, "Could not check your X follower count. Please try again.");
    }
    const xIdentity = oauth.data
      ? { x_oauth_user_id: oauth.data.x_user_id as string | null, x_username: oauth.data.x_username as string | null, x_followers: (oauth.data.x_followers ?? null) as number | null }
      : { x_oauth_user_id: cherryX!.xUserId, x_username: cherryX!.handle, x_followers: cherryX!.followers };

    const walletRow = await supabase.from("profiles").select("wallet_address").eq("id", user.id).maybeSingle();
    if (walletRow.error) throwDb(walletRow.error, "load wallet");
    const walletCheck = await assessWalletForEarlyAdopters(walletRow.data?.wallet_address as string | null);
    if (!walletCheck.ok) throw new HttpError(400, walletCheck.message);

    const rhiveApply = await loadEarlyAdopterRhiveApplySnapshot(user.id);
    assertEarlyAdopterRhiveApplyMinimum(rhiveApply);
    const rhiveUsd = rhiveApply.rhiveUsdValue;
    const rhivePriority = rhiveApply.rhivePriorityReview;

    const applicationRow: Record<string, unknown> = {
      user_id: user.id,
      status: "pending",
      niches: body.niches,
      devices: body.devices,
      sample_feedback: body.sampleFeedback,
      optional_social_url: body.optionalSocialUrl ?? null,
      x_oauth_user_id: xIdentity.x_oauth_user_id,
      x_username: xIdentity.x_username,
      x_followers: xIdentity.x_followers,
      wallet_tx_count: walletCheck.txCount,
      wallet_first_tx_at: walletCheck.firstTxAt,
      rhive_usd_at_apply: rhiveUsd,
      rhive_priority_review: rhivePriority,
      updated_at: new Date().toISOString(),
    };

    const upsert = await supabase.from("ea_applications").upsert(applicationRow, { onConflict: "user_id" });
    if (upsert.error) {
      const msg = upsert.error.message.toLowerCase();
      if (msg.includes("rhive_usd_at_apply") || msg.includes("rhive_priority_review")) {
        delete applicationRow.rhive_usd_at_apply;
        delete applicationRow.rhive_priority_review;
        const fallback = await supabase.from("ea_applications").upsert(applicationRow, { onConflict: "user_id" });
        if (fallback.error) throwDb(fallback.error, "save ea application");
        res.json({
          ok: true,
          status: "pending",
          rhivePriorityReview: rhivePriority,
          rhiveUsdAtApply: rhiveUsd,
        });
        return;
      }
      throwDb(upsert.error, "save ea application");
    }
    res.json({
      ok: true,
      status: "pending",
      rhivePriorityReview: rhivePriority,
      rhiveUsdAtApply: rhiveUsd,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/apply/status", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const [app, oauth] = await Promise.all([
      supabase.from("ea_applications").select("status, reapply_after, created_at").eq("user_id", user.id).maybeSingle(),
      supabase.from("ea_oauth_tokens").select("x_username").eq("user_id", user.id).maybeSingle(),
    ]);
    if (app.error) throwDb(app.error, "load ea application");
    if (oauth.error) throwDb(oauth.error, "load ea oauth");
    const tester = await loadTesterProfile(user.id);
    const rhiveApply = await loadEarlyAdopterRhiveApplySnapshot(user.id);
    const cherryX = oauth.data ? null : await cherryEaIdentity(supabase, user.id, { allowMissing: true });
    const xReady = Boolean(oauth.data) || Boolean(cherryX?.ready);
    const canApply =
      !tester &&
      app.data?.status !== "approved" &&
      app.data?.status !== "pending" &&
      xReady &&
      rhiveApply.walletActivityOk &&
      rhiveApply.meetsRhiveMinimum &&
      (!app.data?.reapply_after || Date.parse(app.data.reapply_after as string) <= Date.now());

    res.json({
      ok: true,
      application: app.data ?? null,
      testerProfile: tester ? { alias: `Tester #${String(tester.tester_number).padStart(3, "0")}`, isAvailable: tester.is_available } : null,
      xOAuthConnected: Boolean(oauth.data),
      ...(cherryX !== null || (!oauth.data && (await isCherryUser(supabase, user.id)))
        ? { cherryAccount: true, cherryXProfile: cherryX
            ? { handle: cherryX.handle, status: cherryX.status, bioVerified: cherryX.bioVerified, followers: cherryX.followers, followersOk: cherryX.ready, followersTooLow: cherryX.followersTooLow }
            : { handle: null, status: (await cherryEaStatus(supabase, user.id)), bioVerified: false, followers: null, followersOk: false, followersTooLow: false } }
        : {}),
      rhiveApply,
      canSubmitApplication: canApply,
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/tester/availability", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(z.object({ isAvailable: z.boolean() }).strict(), req.body);
    await requireApprovedTester(user.id);
    if (body.isAvailable) {
      const rhiveApply = await loadEarlyAdopterRhiveApplySnapshot(user.id);
      assertEarlyAdopterRhiveApplyMinimum(rhiveApply);
    }
    await supabase.from("ea_tester_profiles").update({ is_available: body.isAvailable }).eq("user_id", user.id);
    res.json({ ok: true, isAvailable: body.isAvailable });
  } catch (error) {
    next(error);
  }
});

router.get("/directory", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const gate = await founderGateSnapshot(user.id);
    if (!gate.qualified) throw new HttpError(403, "Qualifying bounty gate not met");
    const access = await subscriptionAccess(user.id);
    if (!access.canBrowseDirectory) throw new HttpError(403, "Active Early Adopters subscription required");

    const niche = typeof req.query.niche === "string" ? req.query.niche : undefined;
    const device = typeof req.query.device === "string" ? req.query.device : undefined;
    const availableOnly = req.query.available === "true";
    const minApproval = req.query.minApproval === "90";

    let q = supabase
      .from("ea_tester_profiles")
      .select(
        "user_id, tester_number, niches, devices, is_available, reports_submitted, reports_approved, missions_completed, rating_sum, rating_count",
      );
    if (availableOnly) q = q.eq("is_available", true);

    const rows = await q.limit(100);
    if (rows.error) throwDb(rows.error, "load ea directory");

    const apps = await supabase
      .from("ea_applications")
      .select("user_id, x_followers, wallet_first_tx_at")
      .eq("status", "approved");
    if (apps.error) throwDb(apps.error, "load ea app metrics");
    const appByUser = new Map((apps.data ?? []).map((a) => [a.user_id as string, a]));

    let entries = (rows.data ?? []).map((row) => {
      const app = appByUser.get(row.user_id as string);
      const card = mapPublicTesterCard({
        tester_number: row.tester_number as number,
        niches: row.niches as string[],
        devices: row.devices as string[],
        is_available: row.is_available as boolean,
        reports_submitted: row.reports_submitted as number,
        reports_approved: row.reports_approved as number,
        missions_completed: row.missions_completed as number,
        rating_sum: row.rating_sum as number,
        rating_count: row.rating_count as number,
        x_followers: app?.x_followers as number | null,
        wallet_first_tx_at: app?.wallet_first_tx_at as string | null,
      });
      return { ...card, testerUserId: row.user_id as string };
    });

    if (niche) entries = entries.filter((e) => e.niches.includes(niche));
    if (device) entries = entries.filter((e) => e.devices.includes(device));
    if (minApproval) entries = entries.filter((e) => (e.approvalRatePct ?? 0) >= 90);

    res.json({ ok: true, entries, invitesRemaining: access.sub ? EA_INVITES_PER_CYCLE - (access.sub.invites_used ?? 0) : 0 });
  } catch (error) {
    next(error);
  }
});

router.post("/invites", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z
        .object({
          testerUserId: z.string().uuid(),
          projectName: z.string().trim().min(1).max(120),
          testUrl: z.string().url().refine((u) => u.startsWith("https://"), "https only"),
          instructions: z.string().trim().min(40).max(4000),
          checklistItems: z
            .array(z.enum(EA_CHECKLIST_PRESETS as unknown as [string, ...string[]]))
            .min(1)
            .max(8),
          rewardUsdc: z.coerce.number().nonnegative().optional(),
        })
        .strict(),
      req.body,
    );

    const access = await subscriptionAccess(user.id);
    if (!access.canSendInvites || !access.sub) throw new HttpError(403, "Subscription required");
    if (access.sub.invites_used >= access.sub.invites_limit) throw new HttpError(409, "Invite limit reached for this cycle");

    const pending = await supabase
      .from("ea_invites")
      .select("id", { count: "exact", head: true })
      .eq("founder_id", user.id)
      .eq("status", "pending");
    if ((pending.count ?? 0) >= EA_MAX_PENDING_INVITES_FOUNDER) throw new HttpError(409, "Too many pending invites");

    const tester = await supabase
      .from("ea_tester_profiles")
      .select("user_id, is_available")
      .eq("user_id", body.testerUserId)
      .maybeSingle();
    if (!tester.data?.is_available) throw new HttpError(409, "Tester is not available");

    const active = await supabase
      .from("ea_invites")
      .select("id", { count: "exact", head: true })
      .eq("tester_user_id", body.testerUserId)
      .in("status", ["pending", "accepted"]);
    if ((active.count ?? 0) >= EA_MAX_ACTIVE_ACCEPTS_TESTER) throw new HttpError(409, "Tester has too many active missions");

    const ea = earlyAdoptersConfig();
    const reward = asUsdc(body.rewardUsdc ?? 0);
    if (ea.rewardsEnabled && reward > 0 && reward < EA_MIN_REWARD_USDC) {
      throw new HttpError(400, `Minimum reward is ${EA_MIN_REWARD_USDC} USDC`);
    }
    const compensationType = ea.rewardsEnabled && reward > 0 ? "usdc" : "reputation_only";

    const inserted = await supabase
      .from("ea_invites")
      .insert({
        founder_id: user.id,
        tester_user_id: body.testerUserId,
        project_name: body.projectName,
        test_url: body.testUrl,
        instructions: body.instructions,
        checklist_items: body.checklistItems,
        reward_usdc: compensationType === "usdc" ? reward : null,
        compensation_type: compensationType,
        status: "pending",
      })
      .select("id, status, created_at")
      .single();
    if (inserted.error) throwDb(inserted.error, "create ea invite");

    await supabase.from("ea_founder_subscriptions").update({ invites_used: access.sub.invites_used + 1 }).eq("id", access.sub.id);
    const rep = await supabase.from("ea_founder_reputation").select("invites_sent").eq("founder_id", user.id).maybeSingle();
    const invitesSent = Number(rep.data?.invites_sent ?? 0) + 1;
    await supabase.from("ea_founder_reputation").upsert({ founder_id: user.id, invites_sent: invitesSent });

    res.status(201).json({ ok: true, invite: inserted.data });
  } catch (error) {
    next(error);
  }
});

router.get("/invites", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const role = req.query.role === "founder" ? "founder" : "tester";
    const q =
      role === "founder"
        ? supabase.from("ea_invites").select("*").eq("founder_id", user.id).order("created_at", { ascending: false })
        : supabase.from("ea_invites").select("*").eq("tester_user_id", user.id).order("created_at", { ascending: false });
    const rows = await q.limit(50);
    if (rows.error) throwDb(rows.error, "list ea invites");
    res.json({ ok: true, invites: rows.data ?? [] });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/respond", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const body = parseBody(z.object({ decision: z.enum(["accept", "decline"]) }).strict(), req.body);
    const inv = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
    if (!inv.data || inv.data.tester_user_id !== user.id) throw new HttpError(404, "Invite not found");
    if (inv.data.status !== "pending") throw new HttpError(409, "Invite is not pending");

    if (body.decision === "decline") {
      await supabase.from("ea_invites").update({ status: "declined" }).eq("id", inviteId);
      res.json({ ok: true, status: "declined" });
      return;
    }

    const due = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    if (inv.data.compensation_type === "usdc" && asUsdc(inv.data.reward_usdc) > 0) {
      await reserveInviteReward(inv.data.founder_id as string, inviteId, asUsdc(inv.data.reward_usdc));
    }
    await supabase
      .from("ea_invites")
      .update({ status: "accepted", accepted_at: new Date().toISOString(), report_due_at: due })
      .eq("id", inviteId);
    res.json({ ok: true, status: "accepted", reportDueAt: due });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/cancel", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const inv = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
    if (!inv.data || inv.data.founder_id !== user.id) throw new HttpError(404, "Invite not found");
    if (inv.data.status !== "pending") throw new HttpError(409, "Only pending invites can be cancelled");
    await supabase.from("ea_invites").update({ status: "cancelled" }).eq("id", inviteId);
    res.json({ ok: true, status: "cancelled" });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/withdraw", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const inv = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
    if (!inv.data || inv.data.tester_user_id !== user.id) throw new HttpError(404, "Invite not found");
    if (inv.data.status !== "accepted") throw new HttpError(409, "Invite is not active");
    if (asUsdc(inv.data.reserved_usdc) > 0) {
      await releaseInviteReserve(inv.data.founder_id as string, inviteId, asUsdc(inv.data.reserved_usdc));
    }
    await supabase.from("ea_invites").update({ status: "withdrawn" }).eq("id", inviteId);
    const prof = await requireApprovedTester(user.id);
    await supabase
      .from("ea_tester_profiles")
      .update({ ghost_streak: Number(prof.ghost_streak ?? 0) + 1 })
      .eq("user_id", user.id);
    res.json({ ok: true, status: "withdrawn" });
  } catch (error) {
    next(error);
  }
});

router.get("/invites/:inviteId/messages", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    await assertInviteParticipant(inviteId, user.id);
    const rows = await supabase
      .from("ea_messages")
      .select("id, sender_id, body, created_at")
      .eq("invite_id", inviteId)
      .order("created_at", { ascending: true });
    if (rows.error) throwDb(rows.error, "load ea messages");
    res.json({ ok: true, messages: rows.data ?? [] });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/messages", requireUser, eaMessageLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const body = parseBody(z.object({ body: z.string().trim().min(1).max(EA_MESSAGE_MAX_CHARS) }).strict(), req.body);
    const inv = await assertInviteParticipant(inviteId, user.id);
    if (!["accepted", "report_submitted", "approved", "rejected"].includes(inv.status as string)) {
      throw new HttpError(409, "Messaging is not open for this invite");
    }
    assertNoOffPlatformContact(body.body, "Message");
    const inserted = await supabase
      .from("ea_messages")
      .insert({ invite_id: inviteId, sender_id: user.id, body: body.body })
      .select("id, created_at")
      .single();
    if (inserted.error) throwDb(inserted.error, "send ea message");
    res.status(201).json({ ok: true, message: inserted.data });
  } catch (error) {
    next(error);
  }
});

router.get("/invites/:inviteId/report", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const inv = await assertInviteParticipant(inviteId, user.id);
    if (!["report_submitted", "approved", "rejected"].includes(inv.status as string)) {
      throw new HttpError(409, "No report for this invite yet");
    }
    const report = await supabase.from("ea_reports").select("*").eq("invite_id", inviteId).maybeSingle();
    if (report.error) throwDb(report.error, "load ea report");
    if (!report.data) throw new HttpError(404, "Report not found");
    res.json({
      ok: true,
      report: {
        id: report.data.id,
        body: report.data.body,
        screenshotUrls: report.data.screenshot_urls ?? [],
        checklistAnswers: report.data.checklist_answers ?? {},
        status: report.data.status,
        createdAt: report.data.created_at,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/reports", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const invRow = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
    if (!invRow.data || invRow.data.tester_user_id !== user.id) throw new HttpError(404, "Invite not found");
    if (invRow.data.status !== "accepted") throw new HttpError(409, "Accept the invite before submitting a report");

    const body = parseBody(
      z
        .object({
          body: z.string().trim().min(EA_REPORT_MIN_CHARS),
          screenshotUrls: z.array(z.string().url().refine((u) => u.startsWith("https://"))).max(10).default([]),
          checklistAnswers: z.record(z.boolean()).default({}),
        })
        .strict(),
      req.body,
    );
    assertNoOffPlatformContact(body.body, "Report");
    assertSafeReportUrls(body.screenshotUrls ?? []);

    const inserted = await supabase
      .from("ea_reports")
      .insert({
        invite_id: inviteId,
        author_id: user.id,
        body: body.body,
        screenshot_urls: body.screenshotUrls,
        checklist_answers: body.checklistAnswers,
        status: "submitted",
      })
      .select("id")
      .single();
    if (inserted.error) throwDb(inserted.error, "submit ea report");

    await supabase.from("ea_invites").update({ status: "report_submitted" }).eq("id", inviteId);

    const prof = await loadTesterProfile(user.id);
    if (prof) {
      await supabase
        .from("ea_tester_profiles")
        .update({ reports_submitted: Number(prof.reports_submitted ?? 0) + 1 })
        .eq("user_id", user.id);
    }

    res.status(201).json({ ok: true, reportId: inserted.data.id });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/reports/decide", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const body = parseBody(z.object({ decision: z.enum(["approve", "reject"]) }).strict(), req.body);
    const inv = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
    if (!inv.data || inv.data.founder_id !== user.id) throw new HttpError(404, "Invite not found");
    if (inv.data.status !== "report_submitted") throw new HttpError(409, "No submitted report to review");

    const report = await supabase.from("ea_reports").select("*").eq("invite_id", inviteId).maybeSingle();
    if (!report.data) throw new HttpError(404, "Report not found");

    const approved = body.decision === "approve";
    await supabase
      .from("ea_reports")
      .update({ status: approved ? "approved" : "rejected", founder_decided_at: new Date().toISOString() })
      .eq("invite_id", inviteId);
    await supabase
      .from("ea_invites")
      .update({
        status: approved ? "approved" : "rejected",
        completed_at: approved ? new Date().toISOString() : null,
      })
      .eq("id", inviteId);

    if (!approved && asUsdc(inv.data.reserved_usdc) > 0) {
      await releaseInviteReserve(inv.data.founder_id as string, inviteId, asUsdc(inv.data.reserved_usdc));
    }

    if (approved) {
      const testerId = inv.data.tester_user_id as string;
      const prof = await loadTesterProfile(testerId);
      if (prof) {
        await supabase
          .from("ea_tester_profiles")
          .update({
            reports_approved: Number(prof.reports_approved ?? 0) + 1,
            missions_completed: Number(prof.missions_completed ?? 0) + 1,
            ghost_streak: 0,
          })
          .eq("user_id", testerId);
      }
      const ea = earlyAdoptersConfig();
      if (ea.rewardsEnabled && inv.data.compensation_type === "usdc" && asUsdc(inv.data.reward_usdc) > 0) {
        await supabase.rpc("ea_apply_beta_payout", {
          p_invite_id: inviteId,
          p_amount: asUsdc(inv.data.reward_usdc),
        });
      }
    }

    res.json({ ok: true, decision: body.decision });
  } catch (error) {
    next(error);
  }
});

router.post("/invites/:inviteId/ratings", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const inviteId = parseParams(InviteId, req.params.inviteId);
    const body = parseBody(z.object({ score: z.number().int().min(1).max(5) }).strict(), req.body);
    const inv = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
    if (!inv.data) throw new HttpError(404, "Invite not found");
    if (!["approved", "rejected"].includes(inv.data.status as string)) {
      throw new HttpError(409, "Rate after the mission is closed");
    }
    const isFounder = inv.data.founder_id === user.id;
    const isTester = inv.data.tester_user_id === user.id;
    if (!isFounder && !isTester) throw new HttpError(403, "Forbidden");
    const rateeId = isFounder ? (inv.data.tester_user_id as string) : (inv.data.founder_id as string);

    await supabase.from("ea_ratings").upsert(
      { invite_id: inviteId, rater_id: user.id, ratee_id: rateeId, score: body.score },
      { onConflict: "invite_id,rater_id" },
    );

    if (isFounder) {
      const prof = await loadTesterProfile(rateeId);
      if (prof) {
        await supabase
          .from("ea_tester_profiles")
          .update({
            rating_sum: Number(prof.rating_sum ?? 0) + body.score,
            rating_count: Number(prof.rating_count ?? 0) + 1,
          })
          .eq("user_id", rateeId);
      }
    } else {
      await supabase.from("ea_founder_reputation").upsert(
        {
          founder_id: rateeId,
          rating_sum: body.score,
          rating_count: 1,
        },
        { onConflict: "founder_id" },
      );
    }

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

async function assertInviteParticipant(inviteId: string, userId: string) {
  const inv = await supabase.from("ea_invites").select("*").eq("id", inviteId).maybeSingle();
  if (!inv.data) throw new HttpError(404, "Invite not found");
  if (inv.data.founder_id !== userId && inv.data.tester_user_id !== userId) throw new HttpError(403, "Forbidden");
  return inv.data;
}

export default router;