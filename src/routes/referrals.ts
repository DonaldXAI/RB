import { Router } from "express";
import { REFERRAL_DEPOSIT_RATE, REFERRAL_VEST_BONUS_USDC, supabase, throwDb } from "../config.js";
import { currentUser, requireUser } from "../middleware/auth.js";

const router = Router();
router.use(requireUser);

router.get("/me", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const referred = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("referred_by", user.id);
    if (referred.error) throwDb(referred.error, "count referrals");

    res.json({
      ok: true,
      referralUserId: user.id,
      referredUserCount: referred.count ?? 0,
      founderDepositBonusRate: REFERRAL_DEPOSIT_RATE,
      creatorFirstVestBonusUsdc: REFERRAL_VEST_BONUS_USDC,
      howItWorks: {
        founderDeposit:
          "When someone you referred launches a pool and deposits, you earn 2% of their campaign budget (USDC in your available balance).",
        creatorVest:
          "When a referred creator’s first bounty vests, you earn a small USDC bonus (0.05 USDC).",
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;