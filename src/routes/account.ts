import { Router } from "express";
import { z } from "zod";
import { HttpError, parseBody, supabase, throwDb } from "../config.js";
import { buildProfileBadges } from "../lib/badges.js";
import { evaluateEligibilityXRun, nextXTierRefreshAt } from "../lib/eligibilityPolicy.js";
import { linkProfileWallet } from "../lib/profileWallet.js";
import { logSecurityEvent } from "../lib/securityEventLog.js";
import { rhiveBalanceForEligibilityRecheck } from "../services/eligibilityXRecheck.js";
import { CREATOR_RULES_VERSION, readCreatorRules } from "../lib/creatorRules.js";
import { currentUser, requireUser } from "../middleware/auth.js";

const router = Router();
router.use(requireUser);

export { CREATOR_RULES_VERSION };

function walletValid(address: string | null | undefined): boolean {
  const trimmed = address?.trim();
  return Boolean(trimmed && trimmed.length >= 32 && trimmed.length <= 64);
}

function buildPending(flags: {
  xUsernameSet: boolean;
  xFollowed: boolean;
  tgJoined: boolean;
  walletLinked: boolean;
  isCryptoVerified: boolean;
  verificationStatus: string | null;
}): string[] {
  const pending: string[] = [];
  if (!flags.xUsernameSet) pending.push("set_x_username");
  if (!flags.walletLinked) pending.push("link_wallet");
  if (!flags.isCryptoVerified || flags.verificationStatus !== "verified") {
    pending.push("complete_eligibility");
  }
  return pending;
}

router.get("/verification", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const row = await supabase
      .from("profiles")
      .select(
        "x_username, x_followed, tg_joined, wallet_address, verification_status, is_crypto_verified, x_badge_type, ai_verification_notes",
      )
      .eq("id", user.id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load profile verification");
    if (!row.data) throw new HttpError(404, "Profile not found");

    const notes = (row.data.ai_verification_notes ?? {}) as Record<string, unknown>;
    const xUsernameSet = Boolean(row.data.x_username?.trim());
    const xFollowed = row.data.x_followed === true;
    const tgJoined = row.data.tg_joined === true;
    const walletLinked = walletValid(row.data.wallet_address as string | null);
    const verificationStatus = (row.data.verification_status as string | null) ?? null;
    const isCryptoVerified = row.data.is_crypto_verified === true;
    const eligibilityPassed = isCryptoVerified && verificationStatus === "verified";
    const socialGatesComplete = true;
    const payoutGatesComplete = walletLinked;

    const flags = {
      xUsernameSet,
      xFollowed,
      tgJoined,
      walletLinked,
      verificationStatus,
      isCryptoVerified,
      eligibilityPassed,
      socialGatesComplete,
      payoutGatesComplete,
    };

    const pending = buildPending({
      xUsernameSet,
      xFollowed,
      tgJoined,
      walletLinked,
      isCryptoVerified,
      verificationStatus,
    });

    const profileBadges = buildProfileBadges(
      row.data.x_badge_type as string | null,
      isCryptoVerified,
      verificationStatus,
    );

    const rhive = await rhiveBalanceForEligibilityRecheck(
      user.id,
      row.data.wallet_address as string | null,
      { fresh: false },
    );
    const xTiming = evaluateEligibilityXRun(notes, rhive.input, rhive.checkedAt);

    res.json({
      ok: true,
      status: pending.length === 0 ? "complete" : "pending",
      flags,
      pending,
      lastEligibilityCheckAt:
        (notes.eligibilityXLastCheckAt as string | undefined) ??
        (notes.eligibilityLastCheckAt as string | undefined) ??
        null,
      nextXCheckAt: xTiming.nextXCheckAt,
      nextXTierRefreshAt: nextXTierRefreshAt(notes),
      rhiveRecheck: xTiming,
      xBadgeType: profileBadges.xBadgeType,
      raidHiveVerified: profileBadges.raidHiveVerified,
      badges: profileBadges.badges,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/wallet", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z.object({ walletAddress: z.string().trim().min(32).max(64) }).strict(),
      req.body ?? {},
    );
    const wallet = await linkProfileWallet(user.id, body.walletAddress);
    await logSecurityEvent({ userId: user.id, kind: "wallet.linked", details: { wallet } });
    res.json({ ok: true, walletAddress: wallet });
  } catch (error) {
    next(error);
  }
});

router.get("/creator-rules", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const row = await supabase
      .from("profiles")
      .select("ai_verification_notes")
      .eq("id", user.id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load creator rules");
    if (!row.data) throw new HttpError(404, "Profile not found");

    const notes = (row.data.ai_verification_notes ?? {}) as Record<string, unknown>;
    res.json({
      ok: true,
      currentVersion: CREATOR_RULES_VERSION,
      ...readCreatorRules(notes),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/creator-rules", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      z
        .object({
          accepted: z.literal(true),
          version: z.string().trim().min(1).max(32),
        })
        .strict(),
      req.body,
    );
    if (body.version !== CREATOR_RULES_VERSION) {
      throw new HttpError(400, `Accept the current creator rules version (${CREATOR_RULES_VERSION})`);
    }

    const loaded = await supabase
      .from("profiles")
      .select("ai_verification_notes")
      .eq("id", user.id)
      .maybeSingle();
    if (loaded.error) throwDb(loaded.error, "load profile for creator rules");
    if (!loaded.data) throw new HttpError(404, "Profile not found");

    const prior = (loaded.data.ai_verification_notes ?? {}) as Record<string, unknown>;
    const acceptedAt = new Date().toISOString();
    const saved = await supabase
      .from("profiles")
      .update({
        ai_verification_notes: {
          ...prior,
          creatorRulesAcceptedAt: acceptedAt,
          creatorRulesVersion: body.version,
        },
      })
      .eq("id", user.id)
      .select("ai_verification_notes")
      .maybeSingle();
    if (saved.error) throwDb(saved.error, "save creator rules acceptance");

    res.json({
      ok: true,
      currentVersion: CREATOR_RULES_VERSION,
      accepted: true,
      acceptedAt,
      version: body.version,
    });
  } catch (error) {
    next(error);
  }
});

export default router;