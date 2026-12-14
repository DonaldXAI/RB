import { Router } from "express";
import { z } from "zod";
import {
  asUsdc,
  assertWalletAddress,
  clientIp,
  config,
  HttpError,
  parseBody,
  parseParams,
  BOUNTY_CATEGORIES_EXPORT as BOUNTY_CATEGORIES,
  recalculateCampaignDepositFees,
  REFERRAL_DEPOSIT_RATE,
  supabase,
  throwDb,
} from "../config.js";
import type { BountyCategory } from "../lib/bountyCategories.js";
import { legacyCampaignLaunchColumns } from "../lib/campaignLegacyLaunch.js";
import { safeOnChainVerifyError } from "../lib/clientSafeErrors.js";
import {
  buildCampaignDepositInstructions,
  inspectDepositTransaction,
  loadFounderLinkedWallet,
} from "../lib/campaignDeposit.js";
import {
  CAMPAIGN_EXTEND_EXTRA_HOURS,
  CAMPAIGN_LAUNCH_DURATION_OPTIONS,
  CAMPAIGN_MAX_FOUNDER_END_EXTENSIONS,
  DEFAULT_CAMPAIGN_LAUNCH_DURATION_HOURS,
  parseExtendExtraHours,
  parseLaunchDurationHours,
  type CampaignExtendExtraHours,
} from "../lib/campaignDuration.js";
import { mapPublicCampaign, PUBLIC_CAMPAIGN_COLUMNS } from "../lib/campaignPublic.js";
import { parseOptionalProjectUrl } from "../lib/projectUrl.js";
import { parseOptionalPromoTicker } from "../lib/promoTicker.js";
import { validateBountyCampaign } from "../services/campaignComplianceGuard.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { campaignsLaunchLimiter } from "../middleware/rateLimits.js";
import { publicCacheSeconds } from "../middleware/publicCache.js";
import type { RhiveTier } from "../lib/rhiveTier.js";
import { verifyUsdcCredit } from "../services/helius.js";
import { afterCampaignActivated } from "../services/campaignBroadcasts.js";
import { resolveRhiveTierForWallet } from "../services/rhiveBalance.js";
import { founderComplianceQueuePriority } from "../services/rhiveFounderUtility.js";
import { trySetCampaignComplianceQueuePriority } from "../services/rhiveQueuePriority.js";
import { founderRhivePerksOptIn, getRhivePerksContext } from "../services/rhiveProfile.js";

const router = Router();

const browseLimit = z.coerce.number().int().min(1).max(50).default(30);
const CampaignId = z.string().uuid();

const CAMPAIGN_REFUND_DISABLED_MESSAGE =
  "Founder refunds are disabled. Extend the pool (up to 2 times) or leave remaining USDC for creators.";

router.get("/launch-config", publicCacheSeconds(3600), (_req, res) => {
  res.json({
    ok: true,
    durationOptions: CAMPAIGN_LAUNCH_DURATION_OPTIONS,
    defaultDurationHours: DEFAULT_CAMPAIGN_LAUNCH_DURATION_HOURS,
    minPoolUsdc: 50,
    maxFounderEndExtensions: CAMPAIGN_MAX_FOUNDER_END_EXTENSIONS,
    founderRefundsEnabled: false,
    endExtensionExtraHours: [...CAMPAIGN_EXTEND_EXTRA_HOURS],
  });
});

router.get("/browse", publicCacheSeconds(30), async (req, res, next) => {
  try {
    const limit = browseLimit.parse(req.query.limit ?? 30);
    const includeEnded = String(req.query.includeEnded ?? "false").toLowerCase() === "true";
    const now = new Date().toISOString();
    let listQuery = supabase
      .from("campaigns")
      .select(PUBLIC_CAMPAIGN_COLUMNS)
      .in("status", ["active", "paused"])
      .order("created_at", { ascending: false })
      .limit(limit);
    let countQuery = supabase
      .from("campaigns")
      .select("id", { count: "exact", head: true })
      .in("status", ["active", "paused"]);
    if (!includeEnded) {
      listQuery = listQuery.gt("ends_at", now);
      countQuery = countQuery.gt("ends_at", now);
    }
    const [rows, counted] = await Promise.all([listQuery, countQuery]);
    if (rows.error) throwDb(rows.error, "browse campaigns");
    if (counted.error) throwDb(counted.error, "count browse campaigns");
    const total = counted.count ?? rows.data?.length ?? 0;
    const campaigns = (rows.data ?? []).map((row) => mapPublicCampaign(row as Record<string, unknown>));
    res.json({
      ok: true,
      limit,
      total,
      hasMore: total > campaigns.length,
      campaigns,
    });
  } catch (error) {
    next(error);
  }
});

/** Public GET /:uuid only; deposit/submissions and named routes still require auth. */
function requireUserExceptPublicCampaignDetail(
  req: Parameters<typeof requireUser>[0],
  res: Parameters<typeof requireUser>[1],
  next: Parameters<typeof requireUser>[2],
): void {
  if (req.method === "GET") {
    const parts = req.path.split("/").filter(Boolean);
    if (parts.length === 1 && CampaignId.safeParse(parts[0]).success) {
      next();
      return;
    }
  }
  void requireUser(req, res, next);
}

router.use(requireUserExceptPublicCampaignDetail);
const TemplateId = z.string().uuid();
const txSignature = z.string().trim().regex(/^[1-9A-HJ-NP-Za-km-z]{64,128}$/);

const templateName = z.string().trim().min(1).max(60);

function normalizeTemplateDraft(value: unknown): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      throw new HttpError(400, "Invalid request");
    }
    throw new HttpError(400, "Invalid request");
  }
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  throw new HttpError(400, "Invalid request");
}

const templateSaveInput = z.object({
  name: z.string().optional(),
  templateName: z.string().optional(),
  draft: z.unknown().optional(),
  fields: z.unknown().optional(),
});

function parseTemplateSave(body: unknown): { name: string; draft: Record<string, unknown> } {
  const raw = parseBody(templateSaveInput, body);
  const name = (raw.name ?? raw.templateName ?? "").trim();
  templateName.parse(name);
  return { name, draft: normalizeTemplateDraft(raw.draft ?? raw.fields ?? {}) };
}

function parseTemplateDeleteId(body: unknown): string {
  const raw = parseBody(
    z.object({
      template_id: TemplateId.optional(),
      id: TemplateId.optional(),
      templateId: TemplateId.optional(),
    }),
    body,
  );
  const templateId = raw.template_id ?? raw.id ?? raw.templateId;
  if (!templateId) throw new HttpError(400, "Invalid request");
  return templateId;
}
const DraftId = z.string().uuid();
const campaignDraft = z.record(z.unknown());
const extraHours = z.union([
  z.literal(CAMPAIGN_EXTEND_EXTRA_HOURS[0]),
  z.literal(CAMPAIGN_EXTEND_EXTRA_HOURS[1]),
  z.literal(CAMPAIGN_EXTEND_EXTRA_HOURS[2]),
]);

const launchInput = z
  .object({
    projectName: z.string().trim().min(1).max(80).optional(),
    project_name: z.string().trim().min(1).max(80).optional(),
    projectHandle: z.string().trim().max(64).optional(),
    project_handle: z.string().trim().max(64).optional(),
    totalBudgetUsdc: z.coerce.number().positive().max(1_000_000).optional(),
    total_budget_usdc: z.coerce.number().positive().max(1_000_000).optional(),
    durationHours: z.coerce.number().int().optional(),
    duration_hours: z.coerce.number().int().optional(),
    endsAt: z.string().datetime().optional(),
    ends_at: z.string().datetime().optional(),
    minFollowers: z.coerce.number().int().min(0).max(1_000_000).optional(),
    min_followers: z.coerce.number().int().min(0).max(1_000_000).optional(),
    bountyRates: z.record(z.coerce.number().nonnegative()).optional(),
    baseRates: z.record(z.coerce.number().nonnegative()).optional(),
    base_rates: z.record(z.coerce.number().nonnegative()).optional(),
    projectBrief: z.string().max(8000).optional(),
    project_brief: z.string().max(8000).optional(),
    deliverableRequirements: z.string().max(8000).optional(),
    deliverable_requirements: z.string().max(8000).optional(),
    requiresXPost: z.boolean().optional(),
    requires_x_post: z.boolean().optional(),
    disclosureRequired: z.boolean().optional(),
    disclosure_required: z.boolean().optional(),
    complianceAcknowledged: z.boolean().optional(),
    compliance_acknowledged: z.boolean().optional(),
    brief: z.string().max(5000).optional(),
    boostFeeUsdc: z.coerce.number().nonnegative().max(100_000).optional(),
    boost_fee_usdc: z.coerce.number().nonnegative().max(100_000).optional(),
    draftId: z.string().uuid().optional(),
    draft_id: z.string().uuid().optional(),
    promoTicker: z.string().trim().max(16).optional(),
    promo_ticker: z.string().trim().max(16).optional(),
    tokenTicker: z.string().trim().max(16).optional(),
    token_ticker: z.string().trim().max(16).optional(),
    tickerOrHashtag: z.string().trim().max(80).optional(),
    ticker_or_hashtag: z.string().trim().max(80).optional(),
    projectUrl: z.string().trim().max(2048).optional(),
    project_url: z.string().trim().max(2048).optional(),
    projectLink: z.string().trim().max(2048).optional(),
    project_link: z.string().trim().max(2048).optional(),
  })
  .strict();

function parseLaunchBody(body: unknown) {
  const raw = parseBody(launchInput, body);
  const projectName = (raw.projectName ?? raw.project_name ?? "").trim();
  if (!projectName) throw new HttpError(400, "Invalid request");
  const totalBudgetUsdc = raw.totalBudgetUsdc ?? raw.total_budget_usdc;
  if (totalBudgetUsdc === undefined || totalBudgetUsdc < 50) {
    throw new HttpError(400, "Bounty pool must be at least 50 USDC");
  }
  const baseRates = { ...(raw.bountyRates ?? raw.baseRates ?? raw.base_rates ?? {}) };
  const projectBrief = (raw.projectBrief ?? raw.project_brief ?? raw.brief ?? "").trim();
  const deliverableRequirements = (raw.deliverableRequirements ?? raw.deliverable_requirements ?? "").trim();
  const complianceAcknowledged = raw.complianceAcknowledged === true || raw.compliance_acknowledged === true;
  let requiresXPost = raw.requiresXPost === true || raw.requires_x_post === true;
  const disclosureRequired = raw.disclosureRequired !== false && raw.disclosure_required !== false;

  let endsAt = raw.endsAt ?? raw.ends_at;
  if (!endsAt) {
    const hours = parseLaunchDurationHours(raw.durationHours ?? raw.duration_hours);
    endsAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  }

  const boostFeeUsdc = asUsdc(raw.boostFeeUsdc ?? raw.boost_fee_usdc ?? 0);

  const handleRaw = (raw.projectHandle ?? raw.project_handle ?? "").trim();
  const projectHandle = handleRaw
    ? handleRaw.replace(/^@/, "").toLowerCase()
    : projectName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);

  const bountyRates = Object.fromEntries(
    BOUNTY_CATEGORIES.map((cat) => [cat, Number(baseRates[cat] ?? 0)]).filter(([, rate]) => Number(rate) > 0),
  ) as Partial<Record<BountyCategory, number>>;

  const fundedCategoryIds = Object.keys(bountyRates);
  if (fundedCategoryIds.length === 1 && fundedCategoryIds[0] === "beta_test") {
    requiresXPost = false;
  }
  const minFollowersRaw = raw.minFollowers ?? raw.min_followers ?? 0;
  const minFollowers = requiresXPost ? minFollowersRaw : 0;

  const promoTickerRaw =
    raw.promoTicker ??
    raw.promo_ticker ??
    raw.tokenTicker ??
    raw.token_ticker ??
    raw.tickerOrHashtag ??
    raw.ticker_or_hashtag;
  const promoTicker = parseOptionalPromoTicker(promoTickerRaw ?? null);

  const projectUrlRaw =
    raw.projectUrl ?? raw.project_url ?? raw.projectLink ?? raw.project_link;
  const projectUrl = parseOptionalProjectUrl(projectUrlRaw ?? null);

  return {
    projectName,
    projectHandle,
    promoTicker,
    projectUrl,
    totalBudgetUsdc: asUsdc(totalBudgetUsdc),
    boostFeeUsdc,
    bundleBoostFeeUsdc: boostFeeUsdc,
    endsAt,
    minFollowers,
    baseRates: bountyRates,
    projectBrief: projectBrief.slice(0, 8000),
    deliverableRequirements: deliverableRequirements.slice(0, 8000),
    requiresXPost,
    disclosureRequired,
    complianceAcknowledged,
    draftId: raw.draftId ?? raw.draft_id ?? null,
  };
}

router.post("/launch", campaignsLaunchLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseLaunchBody(req.body);
    await validateBountyCampaign({
      projectName: body.projectName,
      projectBrief: body.projectBrief,
      deliverableRequirements: body.deliverableRequirements,
      bountyRates: body.baseRates,
      requiresXPost: body.requiresXPost,
      disclosureRequired: body.disclosureRequired,
      complianceAcknowledged: body.complianceAcknowledged,
      tickerOrHashtag: body.promoTicker ? `$${body.promoTicker}` : undefined,
      projectUrl: body.projectUrl ?? undefined,
    });
    const founderCtx = await getRhivePerksContext(user.id);
    const founderTier: RhiveTier = founderCtx.activeTier ?? "starter";
    const launchFees = recalculateCampaignDepositFees(
      {
        total_budget_usdc: body.totalBudgetUsdc,
        boost_fee_usdc: body.boostFeeUsdc,
        bundle_boost_fee_usdc: body.bundleBoostFeeUsdc,
      },
      founderTier,
    );
    const needsAdminReview = body.totalBudgetUsdc >= config.campaignAdminReviewMinUsdc;
    const launchStatus = needsAdminReview ? "pending_admin_review" : "awaiting_deposit";

    const legacyColumns = legacyCampaignLaunchColumns({ baseRates: body.baseRates });

    const inserted = await supabase
      .from("campaigns")
      .insert({
        founder_id: user.id,
        status: launchStatus,
        project_name: body.projectName,
        project_handle: body.projectHandle,
        promo_ticker: body.promoTicker,
        project_url: body.projectUrl,
        total_budget_usdc: body.totalBudgetUsdc,
        platform_fee_usdc: launchFees.platformFeeUsdc,
        boost_fee_usdc: body.boostFeeUsdc,
        bundle_boost_fee_usdc: body.bundleBoostFeeUsdc,
        remaining_budget_usdc: 0,
        ends_at: body.endsAt,
        min_followers: body.minFollowers,
        base_rates: body.baseRates,
        project_brief: body.projectBrief,
        deliverable_requirements: body.deliverableRequirements,
        requires_x_post: body.requiresXPost,
        disclosure_required: body.disclosureRequired,
        compliance_acknowledged_at: body.complianceAcknowledged ? new Date().toISOString() : null,
        ...legacyColumns,
      })
      .select(PUBLIC_CAMPAIGN_COLUMNS)
      .single();
    if (inserted.error) throwDb(inserted.error, "launch campaign");

    if (needsAdminReview) {
      const priority = founderComplianceQueuePriority(founderCtx);
      await trySetCampaignComplianceQueuePriority(inserted.data.id as string, priority);
    }

    if (body.draftId) {
      await supabase
        .from("campaign_drafts")
        .update({ campaign_id: inserted.data.id, updated_at: new Date().toISOString() })
        .eq("id", body.draftId)
        .eq("user_id", user.id);
    }

    const fees = recalculateCampaignDepositFees(
      inserted.data as { total_budget_usdc: number; boost_fee_usdc?: number; bundle_boost_fee_usdc?: number },
      founderTier,
    );
    res.status(201).json({
      ok: true,
      campaign: mapPublicCampaign(inserted.data as Record<string, unknown>),
      founderRhiveTier: founderTier,
      status: launchStatus,
      pendingAdminReview: needsAdminReview,
      complianceQueuePriority: needsAdminReview ? founderComplianceQueuePriority(founderCtx) : 0,
      adminReviewMinUsdc: config.campaignAdminReviewMinUsdc,
      deposit: needsAdminReview
        ? null
        : {
            escrowUsdc: fees.escrowUsdc,
            revenueUsdc: fees.revenueUsdc,
            platformFeeUsdc: fees.platformFeeUsdc,
            boostFeeUsdc: fees.boostFeeUsdc,
          },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/templates", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const rows = await supabase
      .from("campaign_templates")
      .select("id, name, draft")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false });
    if (rows.error) throwDb(rows.error, "load campaign templates");
    res.json({ templates: rows.data ?? [] });
  } catch (error) {
    next(error);
  }
});

router.post("/templates", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseTemplateSave(req.body);
    const saved = await supabase
      .from("campaign_templates")
      .insert({
        user_id: user.id,
        name: body.name,
        draft: body.draft,
        updated_at: new Date().toISOString(),
      })
      .select("id, name, draft")
      .single();
    if (saved.error) throwDb(saved.error, "save campaign template");
    res.status(201).json({
      ok: true,
      template: saved.data,
      templates: [saved.data],
    });
  } catch (error) {
    next(error);
  }
});

router.post("/templates/delete", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const templateId = parseTemplateDeleteId(req.body);
    const removed = await supabase
      .from("campaign_templates")
      .delete()
      .eq("id", templateId)
      .eq("user_id", user.id)
      .select("id")
      .maybeSingle();
    if (removed.error) throwDb(removed.error, "delete campaign template");
    if (!removed.data) throw new HttpError(404, "Template not found");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

router.get("/drafts", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const rows = await supabase
      .from("campaign_drafts")
      .select("id, campaign_id, draft, created_at, updated_at")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false });
    if (rows.error) throwDb(rows.error, "load campaign drafts");
    res.json({
      ok: true,
      drafts: (rows.data ?? []).map((row) => ({
        id: row.id,
        campaignId: row.campaign_id,
        draft: row.draft,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/drafts", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        draft: campaignDraft,
        campaignId: CampaignId.optional(),
      }),
      req.body,
    );
    if (body.campaignId) await ownedCampaign(user.id, body.campaignId);
    const saved = await supabase
      .from("campaign_drafts")
      .insert({
        user_id: user.id,
        campaign_id: body.campaignId ?? null,
        draft: body.draft,
        updated_at: new Date().toISOString(),
      })
      .select("id, campaign_id, draft, created_at, updated_at")
      .single();
    if (saved.error) throwDb(saved.error, "create campaign draft");
    res.status(201).json({ ok: true, draft: saved.data });
  } catch (error) {
    next(error);
  }
});

router.get("/drafts/:draftId", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const draftId = parseParams(DraftId, req.params.draftId);
    const row = await supabase
      .from("campaign_drafts")
      .select("id, campaign_id, draft, created_at, updated_at")
      .eq("id", draftId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load campaign draft");
    if (!row.data) throw new HttpError(404, "Draft not found");
    res.json({ ok: true, draft: row.data });
  } catch (error) {
    next(error);
  }
});

router.patch("/drafts/:draftId", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const draftId = parseParams(DraftId, req.params.draftId);
    const body = parseBody(
      z.object({
        draft: campaignDraft,
        campaignId: CampaignId.nullable().optional(),
      }),
      req.body,
    );
    if (body.campaignId) await ownedCampaign(user.id, body.campaignId);

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), draft: body.draft };
    if (body.campaignId !== undefined) patch.campaign_id = body.campaignId;

    const updated = await supabase
      .from("campaign_drafts")
      .update(patch)
      .eq("id", draftId)
      .eq("user_id", user.id)
      .select("id, campaign_id, draft, created_at, updated_at")
      .maybeSingle();
    if (updated.error) throwDb(updated.error, "update campaign draft");
    if (!updated.data) throw new HttpError(404, "Draft not found");
    res.json({ ok: true, draft: updated.data });
  } catch (error) {
    next(error);
  }
});

router.delete("/drafts/:draftId", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const draftId = parseParams(DraftId, req.params.draftId);
    const removed = await supabase
      .from("campaign_drafts")
      .delete()
      .eq("id", draftId)
      .eq("user_id", user.id)
      .select("id")
      .maybeSingle();
    if (removed.error) throwDb(removed.error, "delete campaign draft");
    if (!removed.data) throw new HttpError(404, "Draft not found");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/** Preview an on-chain tx before verify (no state change) — use after a failed verify to recover UI. */
router.get("/:campaignId/deposit/tx-check", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const campaignId = parseParams(CampaignId, req.params.campaignId);
    const signature = parseParams(txSignature, String(req.query.signature ?? ""));
    const campaign = await ownedCampaign(user.id, campaignId);
    if (campaign.status !== "awaiting_deposit") {
      throw new HttpError(409, "Campaign is not awaiting a deposit");
    }
    const founderCtx = await getRhivePerksContext(user.id);
    const founderTier: RhiveTier = founderCtx.activeTier ?? "starter";
    const check = await inspectDepositTransaction(campaign, founderTier, signature);
    res.json({ ok: true, ...check });
  } catch (error) {
    next(error);
  }
});

/** Founder: recover USDC payment instructions after leaving checkout (awaiting_deposit). */
router.get("/:campaignId/deposit", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const campaignId = parseParams(CampaignId, req.params.campaignId);
    const campaign = await ownedCampaign(user.id, campaignId);
    const founderCtx = await getRhivePerksContext(user.id);
    const founderTier: RhiveTier = founderCtx.activeTier ?? "starter";
    const founderWalletAddress = await loadFounderLinkedWallet(user.id);
    const depositInstructions = buildCampaignDepositInstructions(campaign, founderTier, {
      founderWalletAddress,
    });
    res.json({
      ok: true,
      founderWalletAddress,
      /** Preferred — same shape as founders/performance `depositInstructions`. */
      depositInstructions,
      /** Flat alias for older clients (same fields as depositInstructions). */
      ...depositInstructions,
      campaign: mapPublicCampaign(campaign as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
});

/** Public bounty detail by id (ended pools, deep links — not limited to browse list). */
router.get("/:campaignId", async (req, res, next) => {
  try {
    const campaignId = parseParams(CampaignId, req.params.campaignId);
    const row = await supabase
      .from("campaigns")
      .select(PUBLIC_CAMPAIGN_COLUMNS)
      .eq("id", campaignId)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load campaign");
    if (!row.data) throw new HttpError(404, "Bounty not found");
    const status = String(row.data.status ?? "");
    if (status === "hidden") throw new HttpError(404, "Bounty not found");

    const campaign = mapPublicCampaign(row.data as Record<string, unknown>);
    const acceptingSubmissions =
      status === "active" && Date.parse(String(row.data.ends_at)) > Date.now();
    res.json({
      ok: true,
      campaign,
      acceptingSubmissions,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:campaignId/submissions", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const campaignId = parseParams(CampaignId, req.params.campaignId);
    const campaign = await ownedCampaign(user.id, campaignId);

    const rows = await supabase
      .from("submissions")
      .select(
        "id, raider_id, action_type, deliverable_url, deliverable_text, tweet_url, tweet_text, status, earned_usdc, vests_at, vested, ai_reason, created_at, flagged_by_creator, flag_reason",
      )
      .eq("campaign_id", campaign.id)
      .order("created_at", { ascending: false });
    if (rows.error) throwDb(rows.error, "load submissions");

    res.json({ ok: true, campaignId: campaign.id, submissions: rows.data ?? [] });
  } catch (error) {
    next(error);
  }
});

type Campaign = {
  id: string;
  founder_id: string;
  status: string;
  total_budget_usdc: number | string;
  platform_fee_usdc: number | string;
  boost_fee_usdc: number | string;
  bundle_boost_fee_usdc?: number | string;
  remaining_budget_usdc: number | string;
  ends_at: string;
  founder_extend_count?: number | null;
};

async function ownedCampaign(founderId: string, campaignId: string): Promise<Campaign> {
  const { data, error } = await supabase.from("campaigns").select("*").eq("id", campaignId).maybeSingle();
  if (error) throwDb(error, "load campaign");
  if (!data) throw new HttpError(404, "Campaign not found");
  if (data.founder_id !== founderId) throw new HttpError(403, "You do not own this campaign");
  return data as Campaign;
}

async function assertSignatureUnused(signature: string): Promise<void> {
  const { data, error } = await supabase.from("used_transactions").select("signature").eq("signature", signature).maybeSingle();
  if (error) throwDb(error, "check transaction");
  if (data) throw new HttpError(409, "Transaction signature was already used");
}

/** Prevents another founder from activating a pool with someone else's on-chain payment. */
async function assertDepositSenderMatchesFounder(founderId: string, senderWallet: string): Promise<void> {
  const linked = await loadFounderLinkedWallet(founderId);
  if (!linked) {
    throw new HttpError(
      400,
      "Link your Solana payout wallet on Creator Dashboard before verifying this deposit.",
    );
  }
  const sender = assertWalletAddress(senderWallet);
  if (sender !== linked) {
    throw new HttpError(
      403,
      "This deposit was not sent from your linked payout wallet. Send USDC from that wallet or update it on Creator Dashboard first.",
    );
  }
}

function assertEndedWithBudget(campaign: Campaign): void {
  const ended = Date.parse(campaign.ends_at) <= Date.now();
  const remaining = asUsdc(campaign.remaining_budget_usdc);
  if (!["active", "expired"].includes(campaign.status) || !ended || remaining <= 0) {
    throw new HttpError(409, "Only an ended campaign with budget left can be extended or refunded");
  }
}

async function extendOwnedCampaign(userId: string, campaign: Campaign, hours: CampaignExtendExtraHours) {
  const used = Number(campaign.founder_extend_count ?? 0);
  if (used >= CAMPAIGN_MAX_FOUNDER_END_EXTENSIONS) {
    throw new HttpError(
      409,
      `This bounty pool can be extended at most ${CAMPAIGN_MAX_FOUNDER_END_EXTENSIONS} times. Unused USDC stays in escrow for creators.`,
    );
  }
  const endsAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("campaigns")
    .update({ status: "active", ends_at: endsAt, founder_extend_count: used + 1 })
    .eq("id", campaign.id)
    .eq("founder_id", userId)
    .eq("founder_extend_count", used)
    .in("status", ["active", "expired"])
    .gt("remaining_budget_usdc", 0)
    .lte("ends_at", new Date().toISOString())
    .select("id, status, ends_at, remaining_budget_usdc, founder_extend_count")
    .maybeSingle();
  if (error) {
    const msg = error.message.toLowerCase();
    if (msg.includes("founder_extend_count") && msg.includes("does not exist")) {
      console.warn("[campaigns] run sql/campaign_promo_ticker.sql for founder_extend_count");
    }
    throwDb(error, "extend campaign");
  }
  if (!data) {
    throw new HttpError(409, "Campaign could not be extended (timer, budget, or extension limit).");
  }
  return data;
}

const verifyDepositFields = z.object({
  campaignId: CampaignId.optional(),
  campaign_id: CampaignId.optional(),
  txSignature: txSignature.optional(),
  deposit_tx_hash: txSignature.optional(),
  revenue_tx_hash: txSignature.optional(),
});

function parseVerifyDepositBody(body: unknown): {
  campaignId: string;
  depositTxHash: string;
  revenueTxHash: string | null;
} {
  const raw = parseBody(verifyDepositFields, body);
  const campaignId = raw.campaignId ?? raw.campaign_id;
  const depositTxHash = raw.deposit_tx_hash ?? raw.txSignature;
  if (!campaignId || !depositTxHash) throw new HttpError(400, "Invalid request");
  return {
    campaignId,
    depositTxHash,
    revenueTxHash: raw.revenue_tx_hash ?? null,
  };
}

function depositVerifyRecovery(
  campaign: Campaign,
  fees: { revenueUsdc: number },
  body: { depositTxHash: string; revenueTxHash: string | null },
): Record<string, unknown> {
  return {
    campaignId: campaign.id,
    stillAwaitingDeposit: campaign.status === "awaiting_deposit",
    defaultVerifyMode: "single_signature",
    hint:
      fees.revenueUsdc > 0 && !body.revenueTxHash
        ? "If you used one wallet transaction for both transfers, submit only deposit_tx_hash."
        : fees.revenueUsdc > 0
          ? "Split verify requires two different transaction signatures."
          : "Submit the escrow funding transaction signature.",
    txCheckPath: `/api/campaigns/${campaign.id}/deposit/tx-check?signature=`,
    retryVerifyAllowed: true,
  };
}

const DEPOSIT_VERIFY_FALLBACK = "Deposit transaction could not be verified";

function depositCheckFailed(
  reason: string,
  recovery?: Record<string, unknown>,
): never {
  throw new HttpError(400, safeOnChainVerifyError(reason, DEPOSIT_VERIFY_FALLBACK), recovery);
}

router.post("/verify-deposit", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseVerifyDepositBody(req.body);
    const campaign = await ownedCampaign(user.id, body.campaignId);
    if (campaign.status === "pending_admin_review") {
      throw new HttpError(
        409,
        "This bounty pool is waiting for RaidHive admin compliance review. You can deposit after it is approved.",
      );
    }
    if (campaign.status !== "awaiting_deposit") {
      throw new HttpError(409, "Campaign is not awaiting a deposit");
    }

    const escrowFees = recalculateCampaignDepositFees(campaign);

    if (body.revenueTxHash && body.revenueTxHash === body.depositTxHash) {
      depositCheckFailed("Deposit and revenue links must be different transactions", {
        ...depositVerifyRecovery(campaign, escrowFees, body),
        hint: "One combined payment: omit revenue_tx_hash and verify with deposit_tx_hash only.",
      });
    }

    await assertSignatureUnused(body.depositTxHash);
    if (body.revenueTxHash) await assertSignatureUnused(body.revenueTxHash);

    let senderWallet: string | undefined;
    let fees = escrowFees;

    if (body.revenueTxHash) {
      const depositLeg = await verifyUsdcCredit(
        body.depositTxHash,
        config.ESCROW_WALLET_ADDRESS,
        escrowFees.escrowUsdc,
        true,
      );
      if (!depositLeg.verified) {
        depositCheckFailed(depositLeg.error ?? DEPOSIT_VERIFY_FALLBACK, depositVerifyRecovery(campaign, fees, body));
      }
      if (!depositLeg.senderWallet) {
        depositCheckFailed("Sender wallet could not be determined", depositVerifyRecovery(campaign, fees, body));
      }

      const founderOptIn = await founderRhivePerksOptIn(user.id);
      const founderTier: RhiveTier = founderOptIn
        ? (await resolveRhiveTierForWallet(depositLeg.senderWallet, { skipCache: true })).tier
        : "starter";
      fees = recalculateCampaignDepositFees(campaign, founderTier);
      if (fees.revenueUsdc <= 0) {
        depositCheckFailed(
          "This campaign does not require a separate revenue transfer",
          depositVerifyRecovery(campaign, fees, body),
        );
      }

      const revenueLeg = await verifyUsdcCredit(
        body.revenueTxHash,
        config.REVENUE_WALLET_ADDRESS,
        fees.revenueUsdc,
        true,
      );
      if (!revenueLeg.verified) {
        depositCheckFailed(
          safeOnChainVerifyError(revenueLeg.error, "Revenue transfer could not be verified"),
          depositVerifyRecovery(campaign, fees, body),
        );
      }

      if (!revenueLeg.senderWallet) {
        depositCheckFailed(
          "Sender wallet could not be determined",
          depositVerifyRecovery(campaign, fees, body),
        );
      }
      if (depositLeg.senderWallet !== revenueLeg.senderWallet) {
        depositCheckFailed(
          "Both transfers must come from the same wallet",
          depositVerifyRecovery(campaign, fees, body),
        );
      }
      senderWallet = depositLeg.senderWallet;
    } else {
      const depositLeg = await verifyUsdcCredit(
        body.depositTxHash,
        config.ESCROW_WALLET_ADDRESS,
        escrowFees.escrowUsdc,
        true,
      );
      if (!depositLeg.verified) {
        depositCheckFailed(depositLeg.error ?? DEPOSIT_VERIFY_FALLBACK, depositVerifyRecovery(campaign, fees, body));
      }
      if (!depositLeg.senderWallet) {
        depositCheckFailed("Sender wallet could not be determined", depositVerifyRecovery(campaign, fees, body));
      }

      const founderOptIn = await founderRhivePerksOptIn(user.id);
      const founderTier: RhiveTier = founderOptIn
        ? (await resolveRhiveTierForWallet(depositLeg.senderWallet, { skipCache: true })).tier
        : "starter";
      fees = recalculateCampaignDepositFees(campaign, founderTier);

      if (fees.revenueUsdc > 0) {
        const revenueLeg = await verifyUsdcCredit(
          body.depositTxHash,
          config.REVENUE_WALLET_ADDRESS,
          fees.revenueUsdc,
          true,
        );
        if (!revenueLeg.verified) {
          depositCheckFailed(
            safeOnChainVerifyError(revenueLeg.error, "Revenue transfer could not be verified"),
            {
              ...depositVerifyRecovery(campaign, fees, body),
              hint: "One-tx pay: submit only deposit_tx_hash. If revenue was a separate tx, include revenue_tx_hash.",
            },
          );
        }
        if (revenueLeg.senderWallet && revenueLeg.senderWallet !== depositLeg.senderWallet) {
          depositCheckFailed(
            "Escrow and revenue transfers must share the same sender wallet",
            depositVerifyRecovery(campaign, fees, body),
          );
        }
      }
      senderWallet = depositLeg.senderWallet;
    }

    if (!senderWallet) {
      depositCheckFailed("Sender wallet could not be determined", depositVerifyRecovery(campaign, fees, body));
    }
    await assertDepositSenderMatchesFounder(user.id, senderWallet);

    const activated = await supabase.rpc("activate_campaign_deposit", {
      p_campaign_id: campaign.id,
      p_founder_id: user.id,
      p_tx: body.depositTxHash,
      p_sender_wallet: senderWallet ?? null,
      p_referral_rate: REFERRAL_DEPOSIT_RATE,
      p_platform_fee: fees.platformFeeUsdc,
      p_boost_fee: fees.boostFeeUsdc,
      p_founder_ip: clientIp(req),
    });
    if (activated.error) throwDb(activated.error, "activate campaign");

    if (body.revenueTxHash) {
      const revenueUsed = await supabase
        .from("used_transactions")
        .insert({ signature: body.revenueTxHash, purpose: "deposit" });
      if (revenueUsed.error) {
        console.error(`[campaigns] revenue tx mark failed: ${revenueUsed.error.message}`);
        throw new HttpError(500, "Campaign activated but revenue transaction could not be recorded");
      }
    }

    void afterCampaignActivated(campaign.id);

    res.json({
      ok: true,
      campaignId: campaign.id,
      status: "active",
      escrowUsdc: fees.escrowUsdc,
      platformFeeUsdc: fees.platformFeeUsdc,
      boostFeeUsdc: fees.boostFeeUsdc,
      remainingBudgetUsdc: fees.escrowUsdc,
      depositTxHash: body.depositTxHash,
      revenueTxHash: body.revenueTxHash,
      referralBonusUsdc: asUsdc(activated.data),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/extend", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        campaignId: CampaignId,
        extraHours: extraHours.optional().default(24),
      }),
      req.body,
    );
    const campaign = await ownedCampaign(user.id, body.campaignId);
    assertEndedWithBudget(campaign);
    const hours = parseExtendExtraHours(body.extraHours ?? 24);
    const data = await extendOwnedCampaign(user.id, campaign, hours);
    res.json({
      ok: true,
      campaign: data,
      feeUsdc: 0,
      extensionsUsed: data.founder_extend_count,
      extensionsRemaining: Math.max(0, CAMPAIGN_MAX_FOUNDER_END_EXTENSIONS - Number(data.founder_extend_count ?? 0)),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/refund", (_req, res) => {
  res.status(410).json({ error: CAMPAIGN_REFUND_DISABLED_MESSAGE });
});

router.post("/expire-action", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        campaignId: CampaignId,
        action: z.enum(["extend"]),
        extraHours: extraHours,
      }),
      req.body,
    );
    const campaign = await ownedCampaign(user.id, body.campaignId);
    assertEndedWithBudget(campaign);

    const data = await extendOwnedCampaign(user.id, campaign, parseExtendExtraHours(body.extraHours));
    res.json({
      ok: true,
      campaign: data,
      feeUsdc: 0,
      extensionsUsed: data.founder_extend_count,
      extensionsRemaining: Math.max(0, CAMPAIGN_MAX_FOUNDER_END_EXTENSIONS - Number(data.founder_extend_count ?? 0)),
    });
  } catch (error) {
    next(error);
  }
});

export default router;