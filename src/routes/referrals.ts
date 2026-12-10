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
import { currentUser, requireUser } from "../middleware/auth.js";

const router = Router();
router.use(requireUser);

function referralShareOrigin(): string {
  const origin = config.FRONTEND_ORIGIN.replace(/\/$/, "");
  if (/localhost|127\.0\.0\.1|lovable\.app/i.test(origin)) return "https://raidhive.xyz";
  return origin;
}

function buildReferralLink(code: string): string {
  return `${referralShareOrigin()}/?ref=${encodeURIComponent(code)}`;
}

router.get("/me", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const referred = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("referred_by", user.id);
    if (referred.error) throwDb(referred.error, "count referrals");

    const referralCode = user.id;
    const referralLink = buildReferralLink(referralCode);
    const referredUserCount = referred.count ?? 0;

    res.json({
      ok: true,
      referralUserId: referralCode,
      referralCode,
      code: referralCode,
      referralLink,
      link: referralLink,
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

/** Attach referrer once at signup if `?ref=` was present (profile.referred_by). */
router.post("/attach", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z
        .object({
          referrerUserId: z.string().uuid().optional(),
          referralCode: z.string().uuid().optional(),
          ref: z.string().uuid().optional(),
        })
        .strict(),
      req.body ?? {},
    );
    const referrerId = body.referrerUserId ?? body.referralCode ?? body.ref;
    if (!referrerId) throw new HttpError(400, "referrerUserId or referralCode is required");
    if (referrerId === user.id) throw new HttpError(400, "You cannot refer yourself");

    const profile = await supabase
      .from("profiles")
      .select("referred_by")
      .eq("id", user.id)
      .maybeSingle();
    if (profile.error) throwDb(profile.error, "load referral profile");
    if (!profile.data) throw new HttpError(404, "Profile not found");
    if (profile.data.referred_by) {
      res.json({ ok: true, attached: false, reason: "already_set", referredBy: profile.data.referred_by });
      return;
    }

    const referrer = await supabase.from("profiles").select("id").eq("id", referrerId).maybeSingle();
    if (referrer.error) throwDb(referrer.error, "load referrer");
    if (!referrer.data) throw new HttpError(404, "Referrer not found");

    const updated = await supabase
      .from("profiles")
      .update({ referred_by: referrerId })
      .eq("id", user.id)
      .is("referred_by", null)
      .select("referred_by")
      .maybeSingle();
    if (updated.error) throwDb(updated.error, "attach referrer");
    if (!updated.data) throw new HttpError(409, "Referrer was already set");

    res.json({ ok: true, attached: true, referredBy: referrerId });
  } catch (error) {
    next(error);
  }
});

export default router;