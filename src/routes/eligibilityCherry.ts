import { Router } from "express";
import { z } from "zod";
import { asUsdc, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { buildProfileBadges } from "../lib/badges.js";
import {
  eligibilityXLastCheckMs,
  ELIGIBILITY_X_COOLDOWN_DAYS,
  evaluateEligibilityXRun,
  nextXTierRefreshAt,
  type EligibilityChecklistItem,
  type EligibilityXRecheckPublic,
} from "../lib/eligibilityPolicy.js";
import { rhiveXRecheckThresholds } from "../lib/eligibilityXRecheckConfig.js";
import { logSecurityEvent } from "../lib/securityEventLog.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { eligibilityVerifyLimiter } from "../middleware/rateLimits.js";
import { profileIsCherryAccount } from "../services/cherryEligibility.js";
import {
  assertUniqueXUserIdForCherry,
  bioContainsCode,
  CHERRY_X_REJECT_REASONS,
  CHERRY_X_REQUIREMENTS,
  cherryPostAuthorMatches,
  cherryXReviewPublic,
  cherryXStatus,
  isBioCodeExpired,
  loadCherryXReview,
  parseXProfileLink,
  REVIEW_COLUMNS,
  submitCherryXProfile,
} from "../services/cherryXProfile.js";
import { completeEligibilityAfterWallet, walletValid } from "../services/eligibilityWalletComplete.js";
import { rhiveBalanceForEligibilityRecheck } from "../services/eligibilityXRecheck.js";
import { fetchTweetAuthorIdOfficial, getUserProfile, voluntaryXPostProof } from "../services/twitter.js";
import { evaluateMainSiteXEligibility } from "../services/xEligibilityEvaluator.js";

/**
 * Cherry mini-app eligibility (Cherry accounts only).
 *   GET  /api/eligibility/cherry                 main-site-parity eligibility status + bio code state
 *   POST /api/eligibility/cherry/x-profile       paste X profile link & press Confirm -> auto-generates bio code
 *   POST /api/eligibility/cherry/verify          prove X ownership via bio code (or post URL), check unique X user ID,
 *                                                and run the exact main-site X eligibility + 10-day / $RHIVE cooldown
 *   POST /api/eligibility/cherry/check           alias for /verify
 *   POST /api/eligibility/cherry/complete-wallet finish after saving Solana wallet (no new X check)
 *
 * Main-site X users (no cherry_id) get 403 here; their /api/eligibility routes are completely unchanged.
 */
const router = Router();
router.use(requireUser);

type CherryProfileRow = {
  id: string;
  wallet_address: string | null;
  x_badge_type: string | null;
  verification_status: string | null;
  is_crypto_verified: boolean | null;
  ai_verification_notes: Record<string, unknown> | null;
  account_age_days: number | null;
  x_followers: number | null;
  posts_count: number | null;
  badge_multiplier: number | null;
};

async function loadCherryProfile(userId: string): Promise<CherryProfileRow> {
  if (!(await profileIsCherryAccount(supabase, userId))) {
    throw new HttpError(403, "Cherry eligibility is only for Cherry mini app accounts.");
  }
  const row = await supabase
    .from("profiles")
    .select(
      "id, wallet_address, x_badge_type, verification_status, is_crypto_verified, ai_verification_notes, account_age_days, x_followers, posts_count, badge_multiplier",
    )
    .eq("id", userId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load cherry profile for eligibility");
  if (!row.data) throw new HttpError(404, "Profile not found");
  return row.data as CherryProfileRow;
}

async function loadCherryTiming(
  userId: string,
  notes: Record<string, unknown>,
  wallet: string | null | undefined,
  options?: { freshRhive?: boolean },
) {
  const rhive = await rhiveBalanceForEligibilityRecheck(userId, wallet, {
    fresh: options?.freshRhive === true,
  });
  const run = evaluateEligibilityXRun(notes, rhive.input, rhive.checkedAt);
  const lastMs = eligibilityXLastCheckMs(notes);
  return {
    rhive,
    lastCheckAt: lastMs !== null ? new Date(lastMs).toISOString() : null,
    nextXCheckAt: run.nextXCheckAt,
    nextXTierRefreshAt: nextXTierRefreshAt(notes),
    canRunXEligibilityCheck: run.canRunXEligibilityCheck,
    xEligibilityCooldownDays: ELIGIBILITY_X_COOLDOWN_DAYS,
    awaitingWalletOnly: notes.eligibilityStatus === "pending_wallet" || typeof notes.xEligibilityPassedAt === "string",
    rhiveRecheck: run as EligibilityXRecheckPublic & {
      nextXCheckAt: string | null;
      canRunXEligibilityCheck: boolean;
      blockReason?: string;
    },
  };
}

async function buildStatusPayload(userId: string, profile: CherryProfileRow, freshRhive = false) {
  const notes = (profile.ai_verification_notes ?? {}) as Record<string, unknown>;
  const checklist = (notes.eligibilityChecklist as EligibilityChecklistItem[] | undefined) ?? [];
  const timing = await loadCherryTiming(userId, notes, profile.wallet_address, { freshRhive });
  const profileBadges = buildProfileBadges(
    profile.x_badge_type,
    profile.is_crypto_verified,
    profile.verification_status,
  );
  const recheckTiers = rhiveXRecheckThresholds();
  const review = await loadCherryXReview(supabase, userId);

  return {
    ok: true as const,
    kind: "cherry" as const,
    passed: profileBadges.raidHiveVerified,
    checkedAt: timing.lastCheckAt,
    walletSaved: walletValid(profile.wallet_address),
    verificationStatus: profile.verification_status,
    isCryptoVerified: Boolean(profile.is_crypto_verified),
    accountAgeDays: profile.account_age_days,
    followers: profile.x_followers,
    postsCount: profile.posts_count,
    lastCheckAt: timing.lastCheckAt,
    nextXCheckAt: timing.nextXCheckAt,
    nextXTierRefreshAt: timing.nextXTierRefreshAt,
    canRunXEligibilityCheck: timing.canRunXEligibilityCheck,
    xEligibilityCooldownDays: timing.xEligibilityCooldownDays,
    awaitingWalletOnly: timing.awaitingWalletOnly,
    checklist,
    xBadgeType: profileBadges.xBadgeType,
    raidHiveVerified: profileBadges.raidHiveVerified,
    badges: profileBadges.badges,
    badgeMultiplier: asUsdc(profile.badge_multiplier ?? 1),
    rhiveRecheck: timing.rhiveRecheck,
    rhiveRecheckTiers: recheckTiers.enabled
      ? {
          usd48h: recheckTiers.usdTier48h,
          usd24h: recheckTiers.usdTier24h,
          usdInstant: recheckTiers.usdInstant,
          maxChecksPerUtcDay: recheckTiers.maxChecksPerUtcDay,
        }
      : null,
    manualX: cherryXReviewPublic(review),
    xRequirements: CHERRY_X_REQUIREMENTS,
    xRejectReasons: CHERRY_X_REJECT_REASONS,
  };
}

router.get("/", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const profile = await loadCherryProfile(user.id);
    res.json(await buildStatusPayload(user.id, profile, false));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/eligibility/cherry/x-profile  { url }
 * Saves the pasted X profile link and immediately issues a one-time bio code.
 * Locked only after approval; rejected or pending users can paste/re-confirm.
 */
router.post("/x-profile", eligibilityVerifyLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const profile = await loadCherryProfile(user.id);
    const body = parseBody(
      z
        .object({
          url: z.string().trim().min(1).max(500).optional(),
          profileUrl: z.string().trim().min(1).max(500).optional(),
        })
        .strict(),
      req.body ?? {},
    );
    const link = parseXProfileLink(body.url ?? body.profileUrl);
    await submitCherryXProfile(supabase, user.id, link);
    res.status(201).json(await buildStatusPayload(user.id, profile, false));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/eligibility/cherry/complete-wallet
 * Exact main-site wallet completion when X checks passed and only the Solana wallet was missing.
 */
router.post("/complete-wallet", async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict(), req.body ?? {});
    await loadCherryProfile(user.id);
    const reviewBeforeWallet = await loadCherryXReview(supabase, user.id);
    if (cherryXStatus(reviewBeforeWallet) !== "approved" || !reviewBeforeWallet?.bio_verified_at) {
      throw new HttpError(409, "Prove ownership of your X profile with the bio code before finishing the wallet step.");
    }
    const result = await completeEligibilityAfterWallet(user.id);
    const profileBadges = buildProfileBadges(
      result.profile.x_badge_type as string | null,
      result.profile.is_crypto_verified as boolean | null,
      result.profile.verification_status as string | null,
    );
    const review = await loadCherryXReview(supabase, user.id);
    res.json({
      ok: true,
      kind: "cherry",
      passed: true,
      alreadyVerified: result.alreadyVerified,
      message: result.alreadyVerified
        ? "You are already RaidHive verified"
        : "Wallet linked — you are RaidHive verified",
      verificationStatus: result.profile.verification_status,
      isCryptoVerified: result.profile.is_crypto_verified,
      checklist: result.checklist,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
      xBadgeType: profileBadges.xBadgeType,
      badgeMultiplier: result.badgeMultiplier,
      manualX: cherryXReviewPublic(review),
      xRequirements: CHERRY_X_REQUIREMENTS,
    });
  } catch (error) {
    next(error);
  }
});

async function handleVerify(req: Parameters<Parameters<typeof router.post>[1]>[0], res: Parameters<Parameters<typeof router.post>[1]>[1], next: Parameters<Parameters<typeof router.post>[1]>[2]) {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z
        .object({
          postUrl: z.string().trim().min(1).max(500).optional(),
        })
        .strict(),
      req.body ?? {},
    );

    const profile = await loadCherryProfile(user.id);
    const notes = (profile.ai_verification_notes ?? {}) as Record<string, unknown>;

    if (profile.is_crypto_verified === true && profile.verification_status === "verified") {
      const payload = await buildStatusPayload(user.id, profile, false);
      res.json({
        ...payload,
        message: "You are already RaidHive verified",
        canRecheckImmediately: false,
      });
      return;
    }

    const review = await loadCherryXReview(supabase, user.id);
    if (!review) {
      throw new HttpError(400, "Paste your X profile link and press Confirm first to receive your bio verification code.");
    }

    // 1. Main-site 10-day cooldown + $RHIVE shortening gate.
    const rhiveAtVerify = await rhiveBalanceForEligibilityRecheck(user.id, profile.wallet_address, {
      fresh: true,
    });
    const runGate = evaluateEligibilityXRun(notes, rhiveAtVerify.input, rhiveAtVerify.checkedAt);
    if (!runGate.canRunXEligibilityCheck) {
      throw new HttpError(429, runGate.blockReason ?? "X eligibility check is on cooldown", {
        nextXCheckAt: runGate.nextXCheckAt,
        rhiveRecheck: runGate,
      });
    }

    // 2. Fetch public X profile (created_at, description/bio, public_metrics, verified, verified_type, id).
    const xProfile = await getUserProfile(review.x_handle, { requireMinAge: false });

    // 3. Prove ownership via one-time bio code (or optional public X post URL).
    //    If ownership was already proven for this exact handle + numeric X user id, skip bio check on recheck.
    //    Ownership stays proven for the same numeric X user id. Older failed checks cleared x_user_id,
    //    so a proven bio (bio_verified_at) on the same handle also counts, unless a different id was saved.
    const sameHandle = (review.x_handle ?? "").trim().replace(/^@/, "").toLowerCase() === xProfile.username.toLowerCase();
    const alreadyOwned =
      Boolean(review.bio_verified_at) &&
      (review.x_user_id === xProfile.id || (review.x_user_id == null && sameHandle));
    if (!alreadyOwned) {
      if (!review.bio_code || isBioCodeExpired(review.bio_code_expires_at)) {
        throw new HttpError(
          400,
          "Your verification code has expired. Press Confirm next to your X profile link to get a fresh code.",
        );
      }

      let codeFound = bioContainsCode(xProfile.bio, review.bio_code);
      if (!codeFound && body.postUrl) {
        try {
          const proof = await voluntaryXPostProof(body.postUrl, xProfile.username);
          // Bind the post to the pasted profile's numeric X user id. Display name is not enough.
          const authorId = await fetchTweetAuthorIdOfficial(proof.url);
          if (!cherryPostAuthorMatches(authorId, xProfile.id)) {
            throw new HttpError(400, "The X post must be published by the X account in your profile link.");
          }
          codeFound = bioContainsCode(proof.textForGrading, review.bio_code);
        } catch (err) {
          if (err instanceof HttpError) throw err;
          codeFound = false;
        }
      }

      if (!codeFound) {
        throw new HttpError(
          400,
          `Verification code ${review.bio_code} was not found in @${xProfile.username}'s X bio. Add the code to your X bio, save your profile on X, and try again (you can remove the code after verification).`,
        );
      }
    }

    // 4. Unique numeric X user ID check — refuse duplicates, never auto-merge with another Cherry or main-site account.
    await assertUniqueXUserIdForCherry(supabase, user.id, xProfile.id, xProfile.username);

    // 5. Mark eligibility pending and run exact main-site X eligibility rules.
    const startedAt = new Date().toISOString();
    const pending = await supabase
      .from("profiles")
      .update({
        verification_status: "pending",
        ai_verification_notes: {
          ...notes,
          eligibilityStatus: "started",
          eligibilityStartedAt: startedAt,
        },
      })
      .eq("id", user.id);
    if (pending.error) throwDb(pending.error, "mark cherry eligibility pending");

    const evaluated = await evaluateMainSiteXEligibility({
      userId: user.id,
      xProfile,
      walletAddress: profile.wallet_address,
      notes,
      rhiveInput: rhiveAtVerify.input,
      rhiveCheckedAt: rhiveAtVerify.checkedAt,
      recheckBand: runGate.recheckBand,
    });

    // 6. Save profile result (exact same columns as main-site routes/eligibility.ts).
    //    Ownership was proven above (bio code, or an earlier proof for this X account), so the X handle is
    //    saved now even if the eligibility checks fail, like the main site saves it at X sign-in.
    //    Duplicates were refused by assertUniqueXUserIdForCherry; the unique index is the final guard.
    const profilePatch: Record<string, unknown> = {
      account_age_days: xProfile.ageDays,
      x_followers: xProfile.followers,
      posts_count: xProfile.tweetCount,
      x_badge_type: evaluated.xBadgeType,
      verification_status: evaluated.verificationStatus,
      is_crypto_verified: evaluated.isCryptoVerified,
      ai_verification_notes: evaluated.resultNotes,
    };
    profilePatch["x_username"] = xProfile.username.toLowerCase();
    const savedProfile = await supabase
      .from("profiles")
      .update(profilePatch)
      .eq("id", user.id)
      .not("cherry_id", "is", null)
      .select(
        "id, x_username, verification_status, is_crypto_verified, account_age_days, x_followers, posts_count, ai_verification_notes",
      )
      .single();
    if (savedProfile.error) {
      if (savedProfile.error.code === "23505") {
        throw new HttpError(
          409,
          "This X account is already linked to another RaidHive account. Accounts are not merged automatically because balances may exist.",
        );
      }
      throwDb(savedProfile.error, "save cherry eligibility result");
    }

    // 7. Save cherry_x_profile_reviews. The numeric x_user_id is kept whenever ownership was proven,
    //    including after a failed eligibility check, so a later recheck does not ask for the bio code again.
    const reviewPatch = evaluated.xTrackOk
      ? {
          x_handle: xProfile.username.toLowerCase(),
          x_profile_url: `https://x.com/${xProfile.username.toLowerCase()}`,
          x_user_id: xProfile.id,
          bio_verified_at: review.bio_verified_at ?? evaluated.finishedAt,
          status: "approved" as const,
          reviewed_at: evaluated.finishedAt,
          reviewed_by: "auto:bio_code",
          reject_reason_code: null,
          reject_reason: null,
          x_followers: xProfile.followers,
          x_badge_type: evaluated.xBadgeType,
          updated_at: evaluated.finishedAt,
        }
      : {
          x_handle: xProfile.username.toLowerCase(),
          x_profile_url: `https://x.com/${xProfile.username.toLowerCase()}`,
          x_user_id: xProfile.id,
          bio_verified_at: review.bio_verified_at ?? evaluated.finishedAt,
          status: "rejected" as const,
          reviewed_at: evaluated.finishedAt,
          reviewed_by: "auto:bio_code",
          reject_reason_code: evaluated.firstFailCode,
          reject_reason: evaluated.firstFailReason,
          // Ownership was proven, so keep the follower count read from X (Early Adopters checks 500 followers).
          x_followers: xProfile.followers,
          x_badge_type: evaluated.xBadgeType,
          updated_at: evaluated.finishedAt,
        };

    const savedReview = await supabase
      .from("cherry_x_profile_reviews")
      .update(reviewPatch)
      .eq("profile_id", user.id)
      .select(REVIEW_COLUMNS)
      .maybeSingle();
    if (savedReview.error) {
      if (savedReview.error.code === "23505") {
        throw new HttpError(409, "This X account is already linked to another RaidHive Cherry account.");
      }
      throwDb(savedReview.error, "save cherry x review result");
    }

    await logSecurityEvent({
      userId: user.id,
      kind: "eligibility.verify",
      details: {
        source: "cherry_bio_code",
        passed: evaluated.passed,
        xTrackOk: evaluated.xTrackOk,
        xUserId: xProfile.id,
        recheckBand: runGate.recheckBand,
        rhiveUsd: rhiveAtVerify.input.rhiveUsdValue,
        aiReviewMethod: evaluated.aiReviewMethod,
      },
    });

    const profileBadges = buildProfileBadges(
      evaluated.xBadgeType,
      savedProfile.data.is_crypto_verified,
      savedProfile.data.verification_status,
    );
    const recheckTiers = rhiveXRecheckThresholds();

    res.json({
      ok: true,
      kind: "cherry",
      passed: evaluated.passed,
      checkedAt: evaluated.finishedAt,
      walletSaved: walletValid(profile.wallet_address),
      message: evaluated.passed
        ? "Eligibility check passed"
        : evaluated.walletOnlyFail
          ? "X checks passed — save your Solana payout wallet, then complete wallet verification."
          : "Some requirements are not met yet. See the checklist. Holding $RHIVE only shortens wait between checks — it does not bypass requirements.",
      verificationStatus: savedProfile.data.verification_status,
      isCryptoVerified: savedProfile.data.is_crypto_verified,
      accountAgeDays: xProfile.ageDays,
      followers: xProfile.followers,
      postsCount: xProfile.tweetCount,
      checklist: evaluated.checklist,
      lastCheckAt: evaluated.finishedAt,
      nextXCheckAt: evaluated.afterRun.nextXCheckAt,
      canRunXEligibilityCheck: evaluated.afterRun.canRunXEligibilityCheck,
      xEligibilityCooldownDays: ELIGIBILITY_X_COOLDOWN_DAYS,
      canRecheckImmediately: false,
      awaitingWalletOnly: evaluated.walletOnlyFail,
      xBadgeType: profileBadges.xBadgeType,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
      badgeMultiplier: evaluated.badgeMultiplier,
      rhiveRecheck: evaluated.afterRun,
      rhiveRecheckTiers: recheckTiers.enabled
        ? {
            usd48h: recheckTiers.usdTier48h,
            usd24h: recheckTiers.usdTier24h,
            usdInstant: recheckTiers.usdInstant,
            maxChecksPerUtcDay: recheckTiers.maxChecksPerUtcDay,
          }
        : null,
      manualX: cherryXReviewPublic((savedReview.data as Parameters<typeof cherryXReviewPublic>[0]) ?? null),
      xRequirements: CHERRY_X_REQUIREMENTS,
      xRejectReasons: CHERRY_X_REJECT_REASONS,
    });
  } catch (error) {
    next(error);
  }
}

router.post("/verify", eligibilityVerifyLimiter, handleVerify);
router.post("/check", eligibilityVerifyLimiter, handleVerify);

export default router;
