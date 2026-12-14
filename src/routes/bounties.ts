import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import {
  asUsdc,
  BOUNTY_CATEGORIES_EXPORT as BOUNTY_CATEGORIES,
  type BountyCategory,
  HttpError,
  parseBody,
  supabase,
  throwDb,
  VESTING_HOURS,
} from "../config.js";
import {
  BOUNTY_CATEGORY_DEFAULT_USDC,
  BOUNTY_CATEGORY_LABELS,
  BOUNTY_CATEGORY_MIN_USDC,
  CATEGORIES_MAY_USE_X_POST,
  CATEGORIES_URL_OPTIONAL,
  isBountyCategory,
} from "../lib/bountyCategories.js";
import { submissionRequiresPublicDisclosure } from "../lib/bountyDisclosure.js";
import {
  campaignRequiresXPost,
  deliverableUrlRequired,
  submissionResubmitEligible,
  xPostPolicyLabel,
} from "../lib/bountySubmissionPolicy.js";
import { assertRaiderCanSubmitWork } from "../lib/raiderSubmitGates.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { bountiesSubmitLimiter } from "../middleware/rateLimits.js";
import { publicCacheSeconds } from "../middleware/publicCache.js";
import { afterVerifiedRaid } from "../services/campaignBroadcasts.js";
import { enforceRhivePerksForUser } from "../services/rhivePerksEnforce.js";
import { gradeBountySubmission } from "../services/submissionGrader.js";
import { refreshXPayTierIfStale } from "../services/xTierRefresh.js";
import { isXStatusUrl, voluntaryXPostProof } from "../services/xOfficial.js";

const router = Router();

type CampaignRow = {
  id: string;
  status: string;
  created_at: string;
  ends_at: string;
  remaining_budget_usdc: number | string;
  min_followers: number | string;
  base_rates: Record<string, number> | null;
  project_brief: string | null;
  brief: string | null;
  deliverable_requirements: string | null;
  requires_x_post: boolean | null;
  disclosure_required: boolean | null;
};

const httpsUrl = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => value.startsWith("https://"), "URL must use https");

const bountySubmitBodySchema = z.object({
  campaignId: z.string().uuid(),
  bountyCategory: z.enum([...BOUNTY_CATEGORIES] as [BountyCategory, ...BountyCategory[]]),
  deliverableUrl: httpsUrl.optional(),
  deliverableText: z.string().trim().min(40).max(20_000),
});

/** Map legacy raid field names; canonical contract uses bountyCategory + deliverable*. */
function normalizeBountySubmitBody(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const o = { ...(raw as Record<string, unknown>) };
  if (o.bountyCategory == null && o.actionType != null) o.bountyCategory = o.actionType;
  if (o.bountyCategory == null && o.action_type != null) o.bountyCategory = o.action_type;
  if (o.deliverableUrl == null && o.tweetUrl != null) o.deliverableUrl = o.tweetUrl;
  if (o.deliverableUrl == null && o.tweet_url != null) o.deliverableUrl = o.tweet_url;
  if (o.deliverableText == null && o.tweetText != null) o.deliverableText = o.tweetText;
  if (o.deliverableText == null && o.tweet_text != null) o.deliverableText = o.tweet_text;
  return o;
}

export async function bountySubmitHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = currentUser(req);
    const replaceRejected = req.originalUrl.includes("/resubmit");
    const body = parseBody(bountySubmitBodySchema, normalizeBountySubmitBody(req.body));

    if (!isBountyCategory(body.bountyCategory)) throw new HttpError(400, "Invalid bounty category");

    const profileResult = await supabase
      .from("profiles")
      .select(
        "x_username, badge_multiplier, x_followers, verification_status, is_crypto_verified, ai_verification_notes",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (profileResult.error) throwDb(profileResult.error, "load creator profile");
    const profileRow = profileResult.data;
    if (!profileRow) throw new HttpError(404, "Profile not found");

    await refreshXPayTierIfStale(user.id, {
      x_username: profileRow.x_username as string | null,
      ai_verification_notes: profileRow.ai_verification_notes,
    });

    const profileReload = await supabase
      .from("profiles")
      .select(
        "x_username, badge_multiplier, x_followers, verification_status, is_crypto_verified, ai_verification_notes",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (profileReload.error) throwDb(profileReload.error, "reload creator profile");
    if (!profileReload.data) throw new HttpError(404, "Profile not found");

    const xUsername = profileReload.data.x_username as string | null;
    if (!xUsername) throw new HttpError(400, "Set your X username before submitting work");

    const multiplier = asUsdc(profileReload.data.badge_multiplier ?? 1);
    if (multiplier < 0.5 || multiplier > 2) throw new HttpError(409, "Badge multiplier is out of range");

    const existing = await supabase
      .from("submissions")
      .select("id, status, resubmit_allowed")
      .eq("campaign_id", body.campaignId)
      .eq("raider_id", user.id)
      .maybeSingle();
    if (existing.error) throwDb(existing.error, "check submission");
    if (existing.data) {
      if (replaceRejected && existing.data.status === "rejected") {
        const resubmitAllowed = existing.data.resubmit_allowed !== false;
        if (!resubmitAllowed) {
          throw new HttpError(409, "This rejection is final — resubmission is not allowed for this bounty.");
        }
        await supabase
          .from("submissions")
          .delete()
          .eq("id", existing.data.id)
          .eq("raider_id", user.id)
          .eq("status", "rejected");
      } else {
        throw new HttpError(409, "You already submitted work for this bounty");
      }
    }

    const campaignResult = await supabase.from("campaigns").select("*").eq("id", body.campaignId).maybeSingle();
    if (campaignResult.error) throwDb(campaignResult.error, "load bounty");
    const campaign = campaignResult.data as CampaignRow | null;
    if (!campaign) throw new HttpError(404, "Bounty not found");
    if (campaign.status !== "active") throw new HttpError(409, "Bounty is not active");
    if (Date.parse(campaign.ends_at) <= Date.now()) throw new HttpError(409, "Bounty has ended");

    assertRaiderCanSubmitWork(profileReload.data, campaign);

    const enforced = await enforceRhivePerksForUser(user.id, "bounty_submit");
    const rhiveCtx = enforced.ctx;
    if (rhiveCtx.perksActive && rhiveCtx.activeTier) {
      const { canRaidPoolNow, raidPoolClosedReason } = await import("../lib/rhiveTier.js");
      const activatedAtMs = Date.parse(campaign.created_at);
      if (!canRaidPoolNow(activatedAtMs, rhiveCtx.activeTier)) {
        throw new HttpError(403, raidPoolClosedReason(rhiveCtx.activeTier));
      }
    }

    const rates = campaign.base_rates ?? {};
    const baseRate = Number(rates[body.bountyCategory]);
    if (!Number.isFinite(baseRate) || baseRate <= 0) {
      throw new HttpError(400, "This bounty category is not funded");
    }

    const requiresXPost = campaignRequiresXPost(campaign);

    if (requiresXPost && !CATEGORIES_MAY_USE_X_POST.has(body.bountyCategory)) {
      throw new HttpError(
        400,
        "This bounty requires a public X post. Choose meme_pack, lore_alpha, short_video, or custom_task.",
      );
    }

    const urlRequired = deliverableUrlRequired(body.bountyCategory, requiresXPost);

    let deliverableUrl = body.deliverableUrl ?? "";
    let gradingText = body.deliverableText;

    if (requiresXPost) {
      if (!body.deliverableUrl || !isXStatusUrl(body.deliverableUrl)) {
        throw new HttpError(400, "This bounty requires a public X post URL in deliverableUrl.");
      }
    }

    if (body.deliverableUrl) {
      if (isXStatusUrl(body.deliverableUrl)) {
        if (!CATEGORIES_MAY_USE_X_POST.has(body.bountyCategory)) {
          throw new HttpError(400, "This category uses in-app or file deliverables, not X post URLs.");
        }
        const proof = await voluntaryXPostProof(body.deliverableUrl, xUsername);
        deliverableUrl = proof.url;
        gradingText = `${body.deliverableText}\n\n---\nX post (oEmbed/API):\n${proof.textForGrading}`;
      }
    } else if (urlRequired) {
      throw new HttpError(400, "deliverableUrl (https) is required for this bounty category.");
    }

    const disclosureRequired = submissionRequiresPublicDisclosure({
      campaignRequiresXPost: requiresXPost,
      bountyCategory: body.bountyCategory,
      deliverableUrl: deliverableUrl || body.deliverableUrl,
    });
    if (
      disclosureRequired &&
      campaign.disclosure_required === false
    ) {
      throw new HttpError(400, "This campaign requires sponsorship disclosure for public X posts but disclosure was disabled at launch.");
    }

    const projectBrief = (campaign.project_brief ?? campaign.brief ?? "").trim();
    const rubric = (campaign.deliverable_requirements ?? campaign.brief ?? "").trim();

    const grade = await gradeBountySubmission({
      bountyCategory: body.bountyCategory,
      projectBrief,
      deliverableRequirements: rubric,
      deliverableText: gradingText,
      deliverableUrl,
      disclosureRequired,
    });

    const rhiveMult = rhiveCtx.perksActive && rhiveCtx.activeTier
      ? (await import("../lib/rhiveTier.js")).rhivePayoutMultiplier(rhiveCtx.activeTier)
      : 1;
    const payoutAmount = asUsdc(baseRate * multiplier * rhiveMult);
    if (asUsdc(campaign.remaining_budget_usdc) < payoutAmount) {
      throw new HttpError(409, "Bounty budget cannot cover this payout");
    }

    const minRate = minCategoryRate(rates);

    if (!grade.approved) {
      const rejected = await supabase
        .from("submissions")
        .insert({
          campaign_id: campaign.id,
          raider_id: user.id,
          action_type: body.bountyCategory,
          tweet_url: deliverableUrl,
          tweet_text: gradingText.slice(0, 8_000),
          deliverable_url: deliverableUrl,
          deliverable_text: gradingText.slice(0, 8_000),
          status: "rejected",
          ai_reason: grade.reason,
          earned_usdc: payoutAmount,
          vested: false,
          resubmit_allowed: grade.resubmitAllowed !== false,
        })
        .select("id, status, ai_reason, earned_usdc")
        .single();
      if (rejected.error) throwDb(rejected.error, "reject submission");
      const resubmit = submissionResubmitEligible({
        submissionStatus: "rejected",
        resubmitAllowed: grade.resubmitAllowed !== false,
        campaign,
      });
      res.status(201).json({
        ok: true,
        submission: {
          ...rejected.data,
          resubmitAllowed: grade.resubmitAllowed !== false,
          resubmitEligible: resubmit.eligible,
          resubmitBlockedReason: resubmit.reason,
        },
        grade,
      });
      return;
    }

    const vestsAt = new Date(Date.now() + VESTING_HOURS * 60 * 60 * 1000).toISOString();
    const created = await supabase.rpc("apply_verified_raid", {
      p_campaign_id: campaign.id,
      p_raider_id: user.id,
      p_amount: payoutAmount,
      p_min_rate: minRate,
      p_action_type: body.bountyCategory,
      p_tweet_url: deliverableUrl,
      p_tweet_text: gradingText.slice(0, 8_000),
      p_ai_reason: grade.reason,
      p_vests_at: vestsAt,
    });
    if (created.error) throwDb(created.error, "verify submission");

    void afterVerifiedRaid(campaign.id);

    res.status(201).json({
      ok: true,
      submission: {
        id: created.data,
        status: "verified",
        earnedUsdc: payoutAmount,
        vestsAt,
        bountyCategory: body.bountyCategory,
        categoryLabel: BOUNTY_CATEGORY_LABELS[body.bountyCategory],
      },
      grade,
    });
  } catch (error) {
    next(error);
  }
}

function minCategoryRate(rates: Record<string, number>): number {
  const positives = BOUNTY_CATEGORIES.map((cat) => Number(rates[cat])).filter((rate) => Number.isFinite(rate) && rate > 0);
  if (!positives.length) return 0;
  return asUsdc(Math.min(...positives));
}

router.get("/categories", publicCacheSeconds(300), async (req, res, next) => {
  try {
    const campaignId = z.string().uuid().optional().parse(req.query.campaignId ?? undefined);
    let requiresXPost = false;
    let campaignStatus: string | null = null;
    let campaignEndsAt: string | null = null;
    if (campaignId) {
      const camp = await supabase
        .from("campaigns")
        .select("requires_x_post, status, ends_at")
        .eq("id", campaignId)
        .maybeSingle();
      if (camp.error) throwDb(camp.error, "load campaign for categories");
      if (camp.data) {
        requiresXPost = camp.data.requires_x_post === true;
        campaignStatus = String(camp.data.status ?? "");
        campaignEndsAt = String(camp.data.ends_at ?? "");
      }
    }
    res.json({
      ok: true,
      campaign:
        campaignId && campaignStatus
          ? {
              campaignId,
              requiresXPost,
              xPostPolicy: xPostPolicyLabel(requiresXPost),
              acceptingSubmissions:
                campaignStatus === "active" &&
                (campaignEndsAt ? Date.parse(campaignEndsAt) > Date.now() : false),
            }
          : null,
      categories: BOUNTY_CATEGORIES.map((id) => ({
        id,
        label: BOUNTY_CATEGORY_LABELS[id],
        mayUseXPost: CATEGORIES_MAY_USE_X_POST.has(id),
        urlOptional: CATEGORIES_URL_OPTIONAL.has(id),
        /** Use this (not urlOptional alone) to show/require the link field when campaignId is set. */
        urlRequired: deliverableUrlRequired(id, requiresXPost),
        minUsdcPerApproval: BOUNTY_CATEGORY_MIN_USDC[id],
        defaultUsdcPerApproval: BOUNTY_CATEGORY_DEFAULT_USDC[id],
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.use(requireUser);
router.post("/submit", bountiesSubmitLimiter, bountySubmitHandler);
router.post("/resubmit", bountiesSubmitLimiter, bountySubmitHandler);

export default router;