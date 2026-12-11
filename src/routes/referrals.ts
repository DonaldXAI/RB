import { Router } from "express";
import { z } from "zod";
import {
  REFERRAL_DEPOSIT_RATE,
  REFERRAL_VEST_BONUS_USDC,
  config,
  HttpError,
  parseBody,
  supabase,
  throwDb,
} from "../config.js";
import { ensureProfileReferralCode, resolveReferrerUserId } from "../lib/referralCode.js";
import { currentUser, requireUser } from "../middleware/auth.js";

const router = Router();

function referralShareOrigin(): string {
  const origin = config.FRONTEND_ORIGIN.replace(/\/$/, "");
  if (/localhost|127\.0\.0\.1|lovable\.app/i.test(origin)) return "https://raidhive.xyz";
  return origin;
}

function buildReferralLink(code: string): string {
  return `${referralShareOrigin()}/?ref=${encodeURIComponent(code)}`;
}

const refToken = z.string().trim().min(1).max(64);

router.get("/me", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const referralCode = await ensureProfileReferralCode(user.id);
    const referralLink = buildReferralLink(referralCode);

    const profile = await supabase
      .from("profiles")
      .select("referred_by")
      .eq("id", user.id)
      .maybeSingle();
    if (profile.error) throwDb(profile.error, "load referral attachment");

    const referred = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("referred_by", user.id);
    if (referred.error) throwDb(referred.error, "count referrals");

    const referredUserCount = referred.count ?? 0;
    const referredBy = (profile.data?.referred_by as string | null) ?? null;

    res.json({
      ok: true,
      referralUserId: user.id,
      referralCode,
      code: referralCode,
      referralLink,
      link: referralLink,
      referredBy,
      canAttachReferrer: !referredBy,
      referredUserCount,
      referredCount: referredUserCount,
      founderDepositBonusRate: REFERRAL_DEPOSIT_RATE,
      founderDepositBonusPercent: Math.round(REFERRAL_DEPOSIT_RATE * 100),
      creatorFirstVestBonusUsdc: REFERRAL_VEST_BONUS_USDC,
      howItWorks: {
        founderDeposit:
          "When someone you referred launches a pool and deposits, you earn 2% of their campaign budget (USDC in your available balance).",
        creatorVest:
          "When a referred creator’s first approved bounty vests, you earn 0.05 USDC (one-time per referred creator).",
      },
    });
  } catch (error) {
    next(error);
  }
});

/** Public: check that ?ref= resolves (short code or legacy UUID). */
router.get("/resolve", async (req, res, next) => {
  try {
    const ref = refToken.parse(String(req.query.ref ?? ""));
    const referrerUserId = await resolveReferrerUserId(ref);
    res.json({ ok: true, valid: true, referrerUserId, referralCode: ref });
  } catch (error) {
    next(error);
  }
});

/** Attach referrer once at signup if `?ref=` was present (profile.referred_by). */
router.post("/attach", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z
        .object({
          referrerUserId: z.string().uuid().optional(),
          referralCode: refToken.optional(),
          ref: refToken.optional(),
        })
        .strict(),
      req.body ?? {},
    );

    const rawRef = body.referrerUserId ?? body.referralCode ?? body.ref;
    if (!rawRef) throw new HttpError(400, "referrerUserId, referralCode, or ref is required");

    const referrerId = await resolveReferrerUserId(rawRef);
    if (referrerId === user.id) throw new HttpError(400, "You cannot refer yourself");

    const profile = await supabase
      .from("profiles")
      .select("referred_by")
      .eq("id", user.id)
      .maybeSingle();
    if (profile.error) throwDb(profile.error, "load referral profile");
    if (!profile.data) throw new HttpError(404, "Profile not found");
    if (profile.data.referred_by) {
      res.json({
        ok: true,
        attached: false,
        reason: "already_set",
        referredBy: profile.data.referred_by,
        retryable: false,
      });
      return;
    }

    const updated = await supabase
      .from("profiles")
      .update({ referred_by: referrerId })
      .eq("id", user.id)
      .is("referred_by", null)
      .select("referred_by")
      .maybeSingle();
    if (updated.error) throwDb(updated.error, "attach referrer");
    if (!updated.data) throw new HttpError(409, "Referrer was already set");

    res.json({ ok: true, attached: true, referredBy: referrerId, retryable: false });
  } catch (error) {
    next(error);
  }
});

export default router;