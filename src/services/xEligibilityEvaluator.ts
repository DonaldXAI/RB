import { MIN_LIFETIME_PUBLIC_POSTS } from "../lib/activityPolicy.js";
import {
  bumpEligibilityAiDailyCount,
  canRunEligibilityAiReview,
  eligibilityAiReviewsRemaining,
} from "../lib/eligibilityAiCap.js";
import {
  bumpEligibilityXDailyCount,
  evaluateEligibilityXRun,
  type EligibilityChecklistItem,
  type EligibilityXRecheckInput,
  type EligibilityXRecheckPublic,
} from "../lib/eligibilityPolicy.js";
import { logSecurityEvent } from "../lib/securityEventLog.js";
import { persistXBadge } from "../lib/xBadge.js";
import { walletValid } from "./eligibilityWalletComplete.js";
import { assessCryptoActivity } from "./openai.js";
import { getRecentUserTweets, type XProfile } from "./twitter.js";

/**
 * Shared main-site X eligibility evaluator (mirrors routes/eligibility.ts exactly).
 * Rules:
 *  - X account age >= 90 days
 *  - Followers >= 150, or >= 100 with a gold, blue or grey badge
 *  - Lifetime public posts >= 15 (MIN_LIFETIME_PUBLIC_POSTS)
 *  - Crypto activity on X and not bot-like (timeline sample + AI/keyword check)
 *  - Valid Solana payout wallet (wallet-only fail enters pending_wallet)
 */
export const MAIN_SITE_MIN_ACCOUNT_AGE_DAYS = 90;
export const MAIN_SITE_MIN_FOLLOWERS_DEFAULT = 150;
export const MAIN_SITE_MIN_FOLLOWERS_BADGE = 100;
export const MAIN_SITE_MIN_PUBLIC_POSTS = MIN_LIFETIME_PUBLIC_POSTS;
const BADGE_FOLLOWER_TYPES = new Set(["gold", "blue", "grey"]);

export function mainSiteMinFollowers(badgeType: string | null | undefined): number {
  const badge = (badgeType ?? "none").toLowerCase();
  return BADGE_FOLLOWER_TYPES.has(badge) ? MAIN_SITE_MIN_FOLLOWERS_BADGE : MAIN_SITE_MIN_FOLLOWERS_DEFAULT;
}

export type EvaluatedXEligibility = {
  passed: boolean;
  xTrackOk: boolean;
  walletOnlyFail: boolean;
  verificationStatus: "verified" | "pending" | "rejected";
  isCryptoVerified: boolean;
  checklist: EligibilityChecklistItem[];
  resultNotes: Record<string, unknown>;
  finishedAt: string;
  xBadgeType: string;
  badgeMultiplier: number;
  afterRun: EligibilityXRecheckPublic & {
    nextXCheckAt: string | null;
    canRunXEligibilityCheck: boolean;
    blockReason?: string;
  };
  firstFailCode: string | null;
  firstFailReason: string | null;
  aiReviewMethod: string;
};

export async function evaluateMainSiteXEligibility(input: {
  userId: string;
  xProfile: XProfile;
  walletAddress: string | null | undefined;
  notes: Record<string, unknown>;
  rhiveInput: EligibilityXRecheckInput;
  rhiveCheckedAt: string | null;
  recheckBand: string;
}): Promise<EvaluatedXEligibility> {
  const { userId, xProfile, walletAddress, notes, rhiveInput, rhiveCheckedAt, recheckBand } = input;

  const badge = await persistXBadge(userId, xProfile.badgeType);
  const tierRefreshedAt = new Date().toISOString();
  const followerTarget = mainSiteMinFollowers(badge.xBadgeType);

  const ageOk = xProfile.ageDays >= MAIN_SITE_MIN_ACCOUNT_AGE_DAYS;
  const reachOk = xProfile.followers >= followerTarget;
  const postsOk = xProfile.tweetCount >= MAIN_SITE_MIN_PUBLIC_POSTS;
  const shouldSampleTimeline = ageOk && reachOk && postsOk;

  let recentTweets: string[] = [];
  if (shouldSampleTimeline) {
    try {
      recentTweets = await getRecentUserTweets(xProfile);
    } catch (error) {
      console.warn("[eligibility-cherry] recent tweets sample failed; continuing with profile only", error);
    }
  }

  let workingNotes: Record<string, unknown> = { ...notes };
  const aiAllowed = shouldSampleTimeline && canRunEligibilityAiReview(workingNotes);
  if (shouldSampleTimeline && !aiAllowed) {
    await logSecurityEvent({
      userId,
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
              ? `Post ${Math.max(0, MAIN_SITE_MIN_PUBLIC_POSTS - xProfile.tweetCount)} more public posts on X, then re-check.`
              : `Grow to ${followerTarget} followers, then re-check.`
            : `Your X account needs ${Math.max(0, MAIN_SITE_MIN_ACCOUNT_AGE_DAYS - xProfile.ageDays)} more days.`,
          tweetsReviewed: 0,
          cryptoRelatedCount: 0,
          reviewMethod: "heuristic" as const,
        };

  if (aiAllowed) {
    workingNotes = bumpEligibilityAiDailyCount(workingNotes);
  }

  const checklist: EligibilityChecklistItem[] = [];

  const ageRemaining = Math.max(0, MAIN_SITE_MIN_ACCOUNT_AGE_DAYS - xProfile.ageDays);
  checklist.push({
    id: "account_age",
    passed: ageOk,
    current: xProfile.ageDays,
    required: MAIN_SITE_MIN_ACCOUNT_AGE_DAYS,
    message: ageOk
      ? "Your X account is old enough."
      : `Your X account needs ${ageRemaining} more days. Re-check once it's ${MAIN_SITE_MIN_ACCOUNT_AGE_DAYS} days old.`,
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

  const postsToGo = Math.max(0, MAIN_SITE_MIN_PUBLIC_POSTS - xProfile.tweetCount);
  const cryptoOk = activityReview.isCryptoTwitter && !activityReview.isBotLikely;
  let activityMessage = postsOk
    ? cryptoOk
      ? activityReview.reviewMethod === "ai"
        ? `Crypto activity OK — ${activityReview.cryptoRelatedCount} of ${activityReview.tweetsReviewed} recent posts look crypto-related.`
        : `Crypto activity OK — ${activityReview.cryptoRelatedCount} of ${activityReview.tweetsReviewed} recent posts (keyword check).`
      : activityReview.reason
    : `Post ${postsToGo} more public posts on X (need ${MAIN_SITE_MIN_PUBLIC_POSTS} lifetime), then re-check.`;
  if (postsOk && !cryptoOk && !activityMessage) {
    activityMessage = "Post more about crypto (tokens, memecoins, chains, DeFi, NFTs, web3), then re-check.";
  }
  const activityOk = postsOk && cryptoOk;
  checklist.push({
    id: "activity",
    passed: activityOk,
    current: xProfile.tweetCount,
    required: MAIN_SITE_MIN_PUBLIC_POSTS,
    message: activityMessage,
  });

  const walletOk = walletValid(walletAddress);
  checklist.push({
    id: "wallet",
    passed: walletOk,
    message: walletOk
      ? "A valid Solana payout wallet is on your profile."
      : "Save a valid Solana wallet in your dashboard, then complete wallet verification (no new X check). Link wallet to use $RHIVE for faster re-checks between X runs.",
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
    eligibilityXLastRhiveUsd: rhiveInput.rhiveUsdValue,
    eligibilityXLastRecheckBand: recheckBand,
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
      rhiveUsdAtCheck: rhiveInput.rhiveUsdValue,
      recheckBand,
    },
  };
  if (walletOnlyFail) {
    resultNotes.xEligibilityPassedAt = finishedAt;
  } else {
    delete resultNotes.xEligibilityPassedAt;
  }

  resultNotes = bumpEligibilityXDailyCount(resultNotes);
  const afterRun = evaluateEligibilityXRun(resultNotes, rhiveInput, rhiveCheckedAt);

  let firstFailCode: string | null = null;
  let firstFailReason: string | null = null;
  if (!xTrackOk) {
    if (!ageOk) {
      firstFailCode = "account_too_new";
      firstFailReason = checklist.find((c) => c.id === "account_age")?.message ?? null;
    } else if (!reachOk) {
      firstFailCode = "not_enough_followers";
      firstFailReason = checklist.find((c) => c.id === "reach")?.message ?? null;
    } else if (!postsOk) {
      firstFailCode = "not_enough_posts";
      firstFailReason = checklist.find((c) => c.id === "activity")?.message ?? null;
    } else if (activityReview.isBotLikely) {
      firstFailCode = "bot_like";
      firstFailReason = activityMessage;
    } else {
      firstFailCode = "not_crypto_active";
      firstFailReason = activityMessage;
    }
  }

  return {
    passed,
    xTrackOk,
    walletOnlyFail,
    verificationStatus: passed ? "verified" : walletOnlyFail ? "pending" : "rejected",
    isCryptoVerified: passed,
    checklist,
    resultNotes,
    finishedAt,
    xBadgeType: badge.xBadgeType,
    badgeMultiplier: badge.badgeMultiplier,
    afterRun,
    firstFailCode,
    firstFailReason,
    aiReviewMethod: activityReview.reviewMethod,
  };
}
