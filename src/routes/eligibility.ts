import { Router } from "express";
import { z } from "zod";
import { asUsdc, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { MIN_LIFETIME_PUBLIC_POSTS } from "../lib/activityPolicy.js";
import { buildProfileBadges } from "../lib/badges.js";
import {
  bumpEligibilityXDailyCount,
  eligibilityXLastCheckMs,
  ELIGIBILITY_X_COOLDOWN_DAYS,
  evaluateEligibilityXRun,
  nextXTierRefreshAt,
  type EligibilityChecklistItem,
  type EligibilityXRecheckPublic,
} from "../lib/eligibilityPolicy.js";
import { rhiveXRecheckThresholds } from "../lib/eligibilityXRecheckConfig.js";
import { persistXBadge } from "../lib/xBadge.js";
import { eligibilityVerifyLimiter } from "../middleware/rateLimits.js";
import { assessCryptoActivity } from "../services/openai.js";
import { completeEligibilityAfterWallet, walletValid } from "../services/eligibilityWalletComplete.js";
import {
  bumpEligibilityAiDailyCount,
  canRunEligibilityAiReview,
  eligibilityAiReviewsRemaining,
} from "../lib/eligibilityAiCap.js";
import { logSecurityEvent } from "../lib/securityEventLog.js";
import { rhiveBalanceForEligibilityRecheck } from "../services/eligibilityXRecheck.js";
import { getRecentUserTweets, getUserProfile } from "../services/twitter.js";
import { profileIsCherryAccount } from "../services/cherryEligibility.js";

const router = Router();
router.use(requireUser);

export type { EligibilityChecklistItem };

const MIN_ACCOUNT_AGE_DAYS = 90;
const MIN_FOLLOWERS_DEFAULT = 150;
const MIN_FOLLOWERS_BADGE = 100;
const MIN_PUBLIC_POSTS = MIN_LIFETIME_PUBLIC_POSTS;
const BADGE_FOLLOWER_TYPES = new Set(["gold", "blue", "grey"]);

type ProfileRow = {
  id: string;
  x_username: string | null;
  wallet_address: string | null;
  x_badge_type: string | null;
  verification_status?: string | null;
  is_crypto_verified?: boolean | null;
  ai_verification_notes?: Record<string, unknown> | null;
  account_age_days?: number | null;
  posts_count?: number | null;
  badge_multiplier?: number | null;
};

function minFollowers(badgeType: string | null | undefined): number {
  const badge = (badgeType ?? "none").toLowerCase();
  return BADGE_FOLLOWER_TYPES.has(badge) ? MIN_FOLLOWERS_BADGE : MIN_FOLLOWERS_DEFAULT;
}

async function loadEligibilityTiming(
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
    lastCheckAt: lastMs !== null ? new Date(lastMs).toISOString() : null,
    nextXCheckAt: run.nextXCheckAt,
    nextXTierRefreshAt: nextXTierRefreshAt(notes),
    canRunXEligibilityCheck: run.canRunXEligibilityCheck,
    xEligibilityCooldownDays: ELIGIBILITY_X_COOLDOWN_DAYS,
    awaitingWalletOnly: notes.eligibilityStatus === "pending_wallet" || typeof notes.xEligibilityPassedAt === "string",
    rhiveRecheck: run as EligibilityXRecheckPublic & {
      nextXCheckAt: string | null;
      canRunXEligibilityCheck: boolean;
    },
  };
}

router.get("/status", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const row = await supabase
      .from("profiles")
      .select(
        "verification_status, is_crypto_verified, account_age_days, x_followers, posts_count, ai_verification_notes, x_badge_type, badge_multiplier, wallet_address",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load eligibility status");
    if (!row.data) throw new HttpError(404, "Profile not found");

    const notes = (row.data.ai_verification_notes ?? {}) as Record<string, unknown>;
    const checklist = notes.eligibilityChecklist as EligibilityChecklistItem[] | undefined;
    const timing = await loadEligibilityTiming(user.id, notes, row.data.wallet_address as string | null, {
      freshRhive: false,
    });

    const profileBadges = buildProfileBadges(
      row.data.x_badge_type,
      row.data.is_crypto_verified,
      row.data.verification_status,
    );
    const recheckTiers = rhiveXRecheckThresholds();
    res.json({
      ok: true,
      passed: profileBadges.raidHiveVerified,
      verificationStatus: row.data.verification_status,
      isCryptoVerified: row.data.is_crypto_verified,
      accountAgeDays: row.data.account_age_days,
      followers: row.data.x_followers,
      postsCount: row.data.posts_count,
      lastCheckAt: timing.lastCheckAt,
      nextXCheckAt: timing.nextXCheckAt,
      nextXTierRefreshAt: timing.nextXTierRefreshAt,
      canRunXEligibilityCheck: timing.canRunXEligibilityCheck,
      xEligibilityCooldownDays: timing.xEligibilityCooldownDays,
      awaitingWalletOnly: timing.awaitingWalletOnly,
      checklist: checklist ?? [],
      xBadgeType: profileBadges.xBadgeType,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
      badgeMultiplier: asUsdc(row.data.badge_multiplier ?? 1),
      rhiveRecheck: timing.rhiveRecheck,
      rhiveRecheckTiers: recheckTiers.enabled
        ? {
            usd48h: recheckTiers.usdTier48h,
            usd24h: recheckTiers.usdTier24h,
            usdInstant: recheckTiers.usdInstant,
            maxChecksPerUtcDay: recheckTiers.maxChecksPerUtcDay,
          }
        : null,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/complete-wallet", async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict(), req.body ?? {});
    // Cherry accounts never finish the X wallet step (that would set X verification).
    if (await profileIsCherryAccount(supabase, user.id)) {
      throw new HttpError(403, "Cherry accounts use the Cherry eligibility check.", { code: "CHERRY_ACCOUNT" });
    }
    const result = await completeEligibilityAfterWallet(user.id);
    const profileBadges = buildProfileBadges(
      result.profile.x_badge_type as string | null,
      result.profile.is_crypto_verified as boolean | null,
      result.profile.verification_status as string | null,
    );
    res.json({
      ok: true,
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
    });
  } catch (error) {
    next(error);
  }
});

router.post("/verify", eligibilityVerifyLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict(), req.body ?? {});

    const loaded = await supabase
      .from("profiles")
      .select(
        "id, x_username, wallet_address, x_badge_type, verification_status, is_crypto_verified, ai_verification_notes, account_age_days, posts_count, badge_multiplier",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (loaded.error) throwDb(loaded.error, "load profile");
    if (!loaded.data) throw new HttpError(404, "Profile not found");

    const profile = loaded.data as ProfileRow;
    const notes = (profile.ai_verification_notes ?? {}) as Record<string, unknown>;

    if (profile.is_crypto_verified === true && profile.verification_status === "verified") {
      const timing = await loadEligibilityTiming(user.id, notes, profile.wallet_address, { freshRhive: false });
      const profileBadges = buildProfileBadges(profile.x_badge_type, true, "verified");
      res.json({
        ok: true,
        passed: true,
        message: "You are already RaidHive verified",
        verificationStatus: "verified",
        isCryptoVerified: true,
        checklist: (notes.eligibilityChecklist as EligibilityChecklistItem[] | undefined) ?? [],
        lastCheckAt: timing.lastCheckAt,
        nextXCheckAt: timing.nextXCheckAt,
        canRecheckImmediately: false,
        raidHiveVerified: profileBadges.raidHiveVerified,
        badges: profileBadges.badges,
        xBadgeType: profileBadges.xBadgeType,
        badgeMultiplier: asUsdc(profile.badge_multiplier ?? 1),
        rhiveRecheck: timing.rhiveRecheck,
      });
      return;
    }

    // Cherry mini app accounts use the separate Cherry check (/api/eligibility/cherry).
    // X-only profiles have no cherry_id, so their X check is unchanged.
    if (await profileIsCherryAccount(supabase, user.id)) {
      throw new HttpError(403, "Cherry accounts use the Cherry eligibility check.", { code: "CHERRY_ACCOUNT" });
    }

    const xUsername = profile.x_username?.trim();
    if (!xUsername) throw new HttpError(400, "Set your X username before an eligibility check");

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
    if (pending.error) throwDb(pending.error, "mark eligibility pending");

    const xProfile = await getUserProfile(xUsername, { requireMinAge: false });
    const badge = await persistXBadge(user.id, xProfile.badgeType);
    const tierRefreshedAt = new Date().toISOString();
    const followerTarget = minFollowers(badge.xBadgeType);

    const ageOk = xProfile.ageDays >= MIN_ACCOUNT_AGE_DAYS;
    const reachOk = xProfile.followers >= followerTarget;
    const postsOk = xProfile.tweetCount >= MIN_PUBLIC_POSTS;
    const shouldSampleTimeline = ageOk && reachOk && postsOk;

    let recentTweets: string[] = [];
    if (shouldSampleTimeline) {
      try {
        recentTweets = await getRecentUserTweets(xProfile);
      } catch (error) {
        console.warn("[eligibility] recent tweets sample failed; continuing with profile only", error);
      }
    }

    let workingNotes = { ...notes };
    const aiAllowed = shouldSampleTimeline && canRunEligibilityAiReview(workingNotes);
    if (shouldSampleTimeline && !aiAllowed) {
      await logSecurityEvent({
        userId: user.id,
        kind: "eligibility.ai_capped",
        details: { remaining: eligibilityAiReviewsRemaining(workingNotes) },
      });
    }

    const activityReview = aiAllowed
      ? await assessCryptoActivity(xProfile, recentTweets)
      : shouldSampleTimeline
        ? {
            isCryptoTwitter: false,
            isBotLikely: false,
            reason:
              "Daily AI eligibility reviews are capped. Try again tomorrow UTC, or improve crypto activity on X and re-check later.",
            tweetsReviewed: recentTweets.length,
            cryptoRelatedCount: 0,
            reviewMethod: "ai_capped" as const,
          }
        : {
          isCryptoTwitter: false,
          isBotLikely: false,
          reason: ageOk
            ? reachOk
              ? `Post ${Math.max(0, MIN_PUBLIC_POSTS - xProfile.tweetCount)} more public posts on X, then re-check.`
              : `Grow to ${followerTarget} followers, then re-check.`
            : `Your X account needs ${Math.max(0, MIN_ACCOUNT_AGE_DAYS - xProfile.ageDays)} more days.`,
          tweetsReviewed: 0,
          cryptoRelatedCount: 0,
          reviewMethod: "heuristic" as const,
        };

    if (aiAllowed) {
      workingNotes = bumpEligibilityAiDailyCount(workingNotes);
    }

    const checklist: EligibilityChecklistItem[] = [];

    const ageRemaining = Math.max(0, MIN_ACCOUNT_AGE_DAYS - xProfile.ageDays);
    checklist.push({
      id: "account_age",
      passed: ageOk,
      current: xProfile.ageDays,
      required: MIN_ACCOUNT_AGE_DAYS,
      message: ageOk
        ? "Your X account is old enough."
        : `Your X account needs ${ageRemaining} more days. Re-check once it's ${MIN_ACCOUNT_AGE_DAYS} days old.`,
    });

    const followersToGo = Math.max(0, followerTarget - xProfile.followers);
    checklist.push({
      id: "reach",
      passed: reachOk,
      current: xProfile.followers,
      required: followerTarget,
      message: reachOk
        ? "You meet the follower requirement."
        : `Grow to ${followerTarget} followers (${followersToGo} to go), then re-check.`,
    });

    const postsToGo = Math.max(0, MIN_PUBLIC_POSTS - xProfile.tweetCount);
    const cryptoOk = activityReview.isCryptoTwitter && !activityReview.isBotLikely;
    let activityMessage = postsOk
      ? cryptoOk
        ? activityReview.reviewMethod === "ai"
          ? `Crypto activity OK — ${activityReview.cryptoRelatedCount} of ${activityReview.tweetsReviewed} recent posts look crypto-related.`
          : `Crypto activity OK — ${activityReview.cryptoRelatedCount} of ${activityReview.tweetsReviewed} recent posts (keyword check).`
        : activityReview.reason
      : `Post ${postsToGo} more public posts on X (need ${MIN_PUBLIC_POSTS} lifetime), then re-check.`;
    if (postsOk && !cryptoOk && !activityMessage) {
      activityMessage =
        "Post more about crypto (tokens, memecoins, chains, DeFi, NFTs, web3), then re-check.";
    }
    const activityOk = postsOk && cryptoOk;
    checklist.push({
      id: "activity",
      passed: activityOk,
      current: xProfile.tweetCount,
      required: MIN_PUBLIC_POSTS,
      message: activityMessage,
    });

    const walletOk = walletValid(profile.wallet_address);
    checklist.push({
      id: "wallet",
      passed: walletOk,
      message: walletOk
        ? "A valid Solana payout wallet is on your profile."
        : "Save a valid Solana wallet in your dashboard, then call POST /api/eligibility/complete-wallet (no new X check). Link wallet to use $RHIVE for faster re-checks between X runs.",
    });

    const xTrackOk = ageOk && reachOk && activityOk;
    const passed = xTrackOk && walletOk;
    const walletOnlyFail = xTrackOk && !walletOk;
    const finishedAt = new Date().toISOString();

    let resultNotes: Record<string, unknown> = {
      ...workingNotes,
      eligibilityStatus: passed ? "passed" : walletOnlyFail ? "pending_wallet" : "failed",
      eligibilityChecklist: checklist,
      eligibilityXLastCheckAt: finishedAt,
      eligibilityLastCheckAt: finishedAt,
      xTierRefreshedAt: tierRefreshedAt,
      eligibilityXLastRhiveUsd: rhiveAtVerify.input.rhiveUsdValue,
      eligibilityXLastRecheckBand: runGate.recheckBand,
      eligibility: {
        checkedAt: finishedAt,
        passed,
        accountAgeDays: xProfile.ageDays,
        followers: xProfile.followers,
        following: xProfile.following,
        postsCount: xProfile.tweetCount,
        tweetCount: xProfile.tweetCount,
        isBotLikely: activityReview.isBotLikely,
        isCryptoTwitter: activityReview.isCryptoTwitter,
        activityReason: activityReview.reason,
        activityReviewMethod: activityReview.reviewMethod,
        tweetsSampled: activityReview.tweetsReviewed,
        cryptoRelatedInSample: activityReview.cryptoRelatedCount,
        followerTarget,
        walletOnlyFail,
        timelineSkipped: !shouldSampleTimeline,
        rhiveUsdAtCheck: rhiveAtVerify.input.rhiveUsdValue,
        recheckBand: runGate.recheckBand,
      },
    };
    if (walletOnlyFail) {
      resultNotes.xEligibilityPassedAt = finishedAt;
    } else {
      delete resultNotes.xEligibilityPassedAt;
    }

    resultNotes = bumpEligibilityXDailyCount(resultNotes);

    const afterRun = evaluateEligibilityXRun(resultNotes, rhiveAtVerify.input, rhiveAtVerify.checkedAt);

    const saved = await supabase
      .from("profiles")
      .update({
        account_age_days: xProfile.ageDays,
        x_followers: xProfile.followers,
        posts_count: xProfile.tweetCount,
        x_badge_type: badge.xBadgeType,
        verification_status: passed ? "verified" : walletOnlyFail ? "pending" : "rejected",
        is_crypto_verified: passed,
        ai_verification_notes: resultNotes,
      })
      .eq("id", user.id)
      .select(
        "id, verification_status, is_crypto_verified, account_age_days, x_followers, posts_count, ai_verification_notes",
      )
      .single();
    if (saved.error) throwDb(saved.error, "save eligibility result");

    await logSecurityEvent({
      userId: user.id,
      kind: "eligibility.verify",
      details: {
        passed,
        recheckBand: runGate.recheckBand,
        rhiveUsd: rhiveAtVerify.input.rhiveUsdValue,
        aiReviewMethod: activityReview.reviewMethod,
      },
    });

    const profileBadges = buildProfileBadges(
      badge.xBadgeType,
      saved.data.is_crypto_verified,
      saved.data.verification_status,
    );
    res.json({
      ok: true,
      passed,
      message: passed
        ? "Eligibility check passed"
        : walletOnlyFail
          ? "X checks passed — save your payout wallet, then POST /api/eligibility/complete-wallet."
          : "Some requirements are not met yet. See the checklist. Holding $RHIVE only shortens wait between checks — it does not bypass requirements.",
      verificationStatus: saved.data.verification_status,
      isCryptoVerified: saved.data.is_crypto_verified,
      accountAgeDays: xProfile.ageDays,
      followers: xProfile.followers,
      postsCount: xProfile.tweetCount,
      checklist,
      lastCheckAt: finishedAt,
      nextXCheckAt: afterRun.nextXCheckAt,
      canRecheckImmediately: false,
      awaitingWalletOnly: walletOnlyFail,
      xBadgeType: profileBadges.xBadgeType,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
      badgeMultiplier: badge.badgeMultiplier,
      rhiveRecheck: afterRun,
    });
  } catch (error) {
    next(error);
  }
});

export default router;