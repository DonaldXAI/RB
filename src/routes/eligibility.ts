import { Router } from "express";
import { z } from "zod";
import { asUsdc, assertWalletAddress, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { MIN_LIFETIME_PUBLIC_POSTS } from "../lib/activityPolicy.js";
import { buildProfileBadges } from "../lib/badges.js";
import { persistXBadge } from "../lib/xBadge.js";
import { assessCryptoActivity } from "../services/openai.js";
import { getRecentUserTweets, getUserProfile } from "../services/twitter.js";

const router = Router();
router.use(requireUser);

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_ACCOUNT_AGE_DAYS = 90;
const MIN_FOLLOWERS_DEFAULT = 150;
const MIN_FOLLOWERS_BADGE = 100;
const MIN_PUBLIC_POSTS = MIN_LIFETIME_PUBLIC_POSTS;
const BADGE_FOLLOWER_TYPES = new Set(["gold", "blue", "grey"]);

export type EligibilityChecklistItem = {
  id: "account_age" | "reach" | "activity" | "wallet";
  passed: boolean;
  message: string;
  current?: number;
  required?: number;
};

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
};

function lastEligibilityCheckAt(notes: Record<string, unknown> | null | undefined): number | null {
  const raw = notes?.eligibilityLastCheckAt;
  if (typeof raw !== "string") return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function minFollowers(badgeType: string | null | undefined): number {
  const badge = (badgeType ?? "none").toLowerCase();
  return BADGE_FOLLOWER_TYPES.has(badge) ? MIN_FOLLOWERS_BADGE : MIN_FOLLOWERS_DEFAULT;
}

function walletValid(address: string | null | undefined): boolean {
  if (!address?.trim()) return false;
  try {
    assertWalletAddress(address);
    return true;
  } catch {
    return false;
  }
}

router.get("/status", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const row = await supabase
      .from("profiles")
      .select(
        "verification_status, is_crypto_verified, account_age_days, x_followers, posts_count, ai_verification_notes, x_badge_type, badge_multiplier",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load eligibility status");
    if (!row.data) throw new HttpError(404, "Profile not found");

    const notes = (row.data.ai_verification_notes ?? {}) as Record<string, unknown>;
    const checklist = notes.eligibilityChecklist as EligibilityChecklistItem[] | undefined;

    const profileBadges = buildProfileBadges(
      row.data.x_badge_type,
      row.data.is_crypto_verified,
      row.data.verification_status,
    );
    res.json({
      ok: true,
      passed: profileBadges.raidHiveVerified,
      verificationStatus: row.data.verification_status,
      isCryptoVerified: row.data.is_crypto_verified,
      accountAgeDays: row.data.account_age_days,
      followers: row.data.x_followers,
      postsCount: row.data.posts_count,
      lastCheckAt: notes.eligibilityLastCheckAt ?? null,
      checklist: checklist ?? [],
      xBadgeType: profileBadges.xBadgeType,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
      badgeMultiplier: asUsdc(row.data.badge_multiplier ?? 1),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/verify", async (req, res, next) => {
  try {
    const user = currentUser(req);
    parseBody(z.object({}).strict(), req.body ?? {});

    const loaded = await supabase
      .from("profiles")
      .select(
        "id, x_username, wallet_address, x_badge_type, verification_status, is_crypto_verified, ai_verification_notes, account_age_days, posts_count",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (loaded.error) throwDb(loaded.error, "load profile");
    if (!loaded.data) throw new HttpError(404, "Profile not found");

    const profile = loaded.data as ProfileRow;
    const notes = (profile.ai_verification_notes ?? {}) as Record<string, unknown>;
    const lastAt = lastEligibilityCheckAt(notes);
    if (lastAt !== null && Date.now() - lastAt < DAY_MS) {
      throw new HttpError(429, "You can re-check once every 24 hours");
    }

    const xUsername = profile.x_username?.trim();
    if (!xUsername) throw new HttpError(400, "Set your X username before an eligibility check");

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
    let recentTweets: string[] = [];
    try {
      recentTweets = await getRecentUserTweets(xProfile);
    } catch (error) {
      console.warn("[eligibility] recent tweets sample failed; continuing with profile only", error);
    }
    const activityReview = await assessCryptoActivity(xProfile, recentTweets);
    const followerTarget = minFollowers(badge.xBadgeType);

    const checklist: EligibilityChecklistItem[] = [];

    const ageOk = xProfile.ageDays >= MIN_ACCOUNT_AGE_DAYS;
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

    const reachOk = xProfile.followers >= followerTarget;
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

    const postsOk = xProfile.tweetCount >= MIN_PUBLIC_POSTS;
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
        : "Save a valid Solana wallet address in your dashboard.",
    });

    const passed = checklist.every((item) => item.passed);
    const failedIds = checklist.filter((item) => !item.passed).map((item) => item.id);
    const walletOnlyFail = failedIds.length === 1 && failedIds[0] === "wallet";
    const finishedAt = new Date().toISOString();
    const resultNotes: Record<string, unknown> = {
      ...notes,
      eligibilityStatus: passed ? "passed" : walletOnlyFail ? "pending_wallet" : "failed",
      eligibilityChecklist: checklist,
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
      },
    };
    if (walletOnlyFail) {
      delete resultNotes.eligibilityLastCheckAt;
    } else {
      resultNotes.eligibilityLastCheckAt = finishedAt;
    }
    const lastCheckAt =
      typeof resultNotes.eligibilityLastCheckAt === "string" ? resultNotes.eligibilityLastCheckAt : null;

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
          ? "Almost there — save your payout wallet, then run Re-Check."
          : "Some requirements are not met yet. See the checklist.",
      verificationStatus: saved.data.verification_status,
      isCryptoVerified: saved.data.is_crypto_verified,
      accountAgeDays: xProfile.ageDays,
      followers: xProfile.followers,
      postsCount: xProfile.tweetCount,
      checklist,
      lastCheckAt,
      canRecheckImmediately: walletOnlyFail,
      xBadgeType: profileBadges.xBadgeType,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
      badgeMultiplier: badge.badgeMultiplier,
    });
  } catch (error) {
    next(error);
  }
});

export default router;