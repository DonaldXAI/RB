import { Router } from "express";
import { z } from "zod";
import { config, HttpError, parseBody, supabase, throwDb } from "../config.js";
import {
  RHIVE_GOLD_VIP_MINUTES,
  RHIVE_SILVER_EARLY_MINUTES,
  publicRhivePerks,
  raidPoolOpensAtMs,
  type RhiveTier,
} from "../lib/rhiveTier.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { publicCacheSeconds } from "../middleware/publicCache.js";
import { publicRhiveUtilityConfig } from "../lib/rhiveUtilityConfig.js";
import { resolveRhiveTierForWallet } from "../services/rhiveBalance.js";
import { listPublicBuybackReceipts } from "../services/rhiveBuybackBroadcast.js";
import { assertProfileOwnsExclusiveWallet } from "../services/eligibilityXRecheck.js";
import { enforceRhivePerksForUser } from "../services/rhivePerksEnforce.js";
import {
  getRhivePerksContext,
  resolveRhiveTierForUser,
  setRhivePerksOptIn,
  walletOnProfile,
} from "../services/rhiveProfile.js";

const router = Router();

const walletParam = z.string().trim().min(32).max(64);

router.get("/config", (_req, res) => {
  const tiersEnabled = config.rhiveTiersEnabled;
  res.json({
    ok: true,
    rhive: {
      tiersEnabled,
      /** `live` when mint is configured on Render; otherwise perks and sync stay off. */
      status: tiersEnabled ? "live" : "coming_soon",
      disabledReason: tiersEnabled
        ? null
        : "RHIVE_MINT_ADDRESS is not set on the API server (expected until token CA is live).",
      mint: config.RHIVE_MINT_ADDRESS ?? null,
      silverUsd: config.RHIVE_SILVER_USD,
      goldUsd: config.RHIVE_GOLD_USD,
      perksRequireOptIn: true,
      poolAccess: {
        goldVipMinutes: RHIVE_GOLD_VIP_MINUTES,
        silverEarlyMinutes: RHIVE_SILVER_EARLY_MINUTES,
      },
      perksByTier: {
        starter: publicRhivePerks("starter"),
        silver: publicRhivePerks("silver"),
        gold: publicRhivePerks("gold"),
      },
      utility: publicRhiveUtilityConfig(),
    },
  });
});

router.get("/utility", (_req, res) => {
  res.json({ ok: true, utility: publicRhiveUtilityConfig() });
});

const buybackLimit = z.coerce.number().int().min(1).max(48).default(12);

router.get("/buybacks", publicCacheSeconds(120), async (req, res, next) => {
  try {
    const limit = buybackLimit.parse(req.query.limit ?? 12);
    const receipts = await listPublicBuybackReceipts(limit);
    res.json({ ok: true, receipts });
  } catch (error) {
    next(error);
  }
});

router.get("/tier", async (req, res, next) => {
  try {
    const wallet = walletParam.parse(req.query.wallet);
    const snapshot = await resolveRhiveTierForWallet(wallet);
    res.json({ ok: true, perksOptIn: false, perksActive: false, ...snapshot });
  } catch (error) {
    next(error);
  }
});

router.use(requireUser);

router.get("/me", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const ctx = await getRhivePerksContext(user.id);
    res.json({
      ok: true,
      walletLinked: Boolean(ctx.wallet),
      perksOptIn: ctx.perksOptIn,
      perksActive: ctx.perksActive,
      wallet: ctx.wallet,
      tier: ctx.snapshot,
    });
  } catch (error) {
    next(error);
  }
});

/** Optional read-only refresh of tier display (does not turn on perks). */
router.post("/sync", async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict().optional().default({}), req.body ?? {});
    const { wallet, snapshot, perksOptIn } = await resolveRhiveTierForUser(user.id, { refresh: true });
    if (!wallet) {
      throw new HttpError(400, "Link a Solana wallet on your profile before checking $RHIVE tier");
    }
    await assertProfileOwnsExclusiveWallet(user.id, wallet);
    if (!snapshot) {
      throw new HttpError(503, "$RHIVE tier lookup is not available yet");
    }
    const perksActive = perksOptIn && config.rhiveTiersEnabled;
    res.json({
      ok: true,
      wallet,
      perksOptIn,
      perksActive,
      tier: snapshot,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/perks/enable", async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict().optional().default({}), req.body ?? {});
    if (!config.rhiveTiersEnabled) {
      throw new HttpError(503, "$RHIVE perks are not live yet");
    }
    const wallet = await walletOnProfile(user.id);
    if (!wallet) {
      throw new HttpError(400, "Link a Solana wallet on your profile before enabling $RHIVE perks");
    }
    await assertProfileOwnsExclusiveWallet(user.id, wallet);
    await setRhivePerksOptIn(user.id, true);
    const enforced = await enforceRhivePerksForUser(user.id, "perks_enable");
    const ctx = enforced.ctx;
    res.json({
      ok: true,
      perksOptIn: true,
      perksActive: ctx.perksActive,
      wallet: ctx.wallet,
      tier: ctx.snapshot,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/perks/disable", async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict().optional().default({}), req.body ?? {});
    await setRhivePerksOptIn(user.id, false);
    res.json({ ok: true, perksOptIn: false, perksActive: false });
  } catch (error) {
    next(error);
  }
});

router.get("/campaign-access/:campaignId", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const campaignId = z.string().uuid().parse(req.params.campaignId);
    const campaign = await supabase
      .from("campaigns")
      .select("id, status, created_at")
      .eq("id", campaignId)
      .maybeSingle();
    if (campaign.error) throwDb(campaign.error, "load campaign for rhive access");
    if (!campaign.data) throw new HttpError(404, "Campaign not found");

    const ctx = await getRhivePerksContext(user.id, { refresh: false });
    const activatedAtMs = Date.parse(campaign.data.created_at as string);
    const tier: RhiveTier = ctx.activeTier ?? "starter";

    if (!ctx.perksActive) {
      res.json({
        ok: true,
        campaignId,
        perksOptIn: ctx.perksOptIn,
        perksActive: false,
        tier: ctx.snapshot?.tier ?? "starter",
        canRaidNow: true,
        opensAt: campaign.data.created_at,
        activatedAt: campaign.data.created_at,
      });
      return;
    }

    const opensAtMs = raidPoolOpensAtMs(activatedAtMs, tier);
    const now = Date.now();

    res.json({
      ok: true,
      campaignId,
      perksOptIn: true,
      perksActive: true,
      tier,
      canRaidNow: now >= opensAtMs,
      opensAt: new Date(opensAtMs).toISOString(),
      activatedAt: campaign.data.created_at,
    });
  } catch (error) {
    next(error);
  }
});

export default router;