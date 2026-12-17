import { Router } from "express";
import { z } from "zod";
import { CALLER_FEED_DELAY_MS, assertCallersModule, callerAlphaForRequest } from "../lib/callerAccess.js";
import { callerAlphaProForProfile, normalizeXUsername, requireProfileWallet } from "../lib/callerAlpha.js";
import { includeDemoRows, isPublicCallerCallRow, mapCallRow, mapCallerRow } from "../lib/callerPublicApi.js";
import { publicCacheSeconds } from "../middleware/publicCache.js";
import { callersIngestLimiter, callersReadLimiter } from "../middleware/rateLimits.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { attachOptionalUser } from "../middleware/optionalUser.js";
import { config, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { MARKET_RULES } from "../lib/callerMarketRules.js";
import {
  CALLER_PRICE_DATA_SOURCE,
  CALLER_PRICE_TRACKING_NOTE,
  CALLER_PRICE_TRACKING_RULE,
} from "../services/callerPriceTracker.js";
import { normalizeCallerHandle, ingestCallerCall } from "../services/callerIngest.js";
import { resolveRhiveTierForWallet } from "../services/rhiveBalance.js";
import { notifyCallerAdmin } from "../services/callerAdminNotify.js";
import { loadCallerAllTimeEntry, loadCallerLeaderboardEntries } from "../services/callerLeaderboard.js";
import {
  DEFAULT_LEADERBOARD_PERIOD,
  LEADERBOARD_PERIODS,
  leaderboardPeriodMeta,
  parseLeaderboardPeriod,
} from "../lib/callerLeaderboardPeriod.js";

const router = Router();

function demoCallerFilter<T extends { is_demo?: boolean }>(rows: T[]): T[] {
  if (includeDemoRows()) return rows;
  return rows.filter((r) => r.is_demo !== true);
}

router.get("/config", publicCacheSeconds(120), (_req, res) => {
  const mint = config.RHIVE_MINT_ADDRESS ?? null;
  res.json({
    ok: true,
    enabled: config.callersModuleEnabled,
    mint,
    alphaProMinTokens: config.RHIVE_CALLER_ALPHA_MIN_TOKENS,
    feedDelayMinutes: config.RHIVE_CALLER_FEED_DELAY_MINUTES,
    submitBondTokens: config.RHIVE_CALLER_SUBMIT_BOND_TOKENS,
    bondEscrowWallet: config.RHIVE_CALLER_BOND_ESCROW_WALLET ?? null,
    rhiveJupiterUrl: mint ? `https://jup.ag/swap/USDC-${mint}` : null,
    winMultipleThreshold: config.CALLER_WIN_PEAK_MULTIPLE,
    winSustainMinutes: config.CALLER_WIN_SUSTAIN_MINUTES,
    winSustainAuditOnly: true,
    minQualityCallsForRank: config.CALLER_MIN_QUALITY_CALLS_FOR_RANK,
    marketRules: {
      hitPeakMultiple: config.CALLER_WIN_PEAK_MULTIPLE,
      minEntryMcUsd: MARKET_RULES.minEntryMcUsd,
      minLiquidityUsd: config.CALLER_MIN_POOL_LIQUIDITY_USD,
      minMeasuredCallsForRank: config.CALLER_MIN_QUALITY_CALLS_FOR_RANK,
      trackingDays: config.CALLER_TRACKING_DAYS,
      rugCurrentRatio: MARKET_RULES.rugCurrentRatio,
      winDefinition: "peak_ath_2x",
      winSustainAuditOnly: true,
    },
    leaderboardPeriods: LEADERBOARD_PERIODS,
    defaultLeaderboardPeriod: DEFAULT_LEADERBOARD_PERIOD,
    disclaimer:
      "$RHIVE is utility for RaidHive Bounties and Caller Analytics — not financial advice. Rankings use tracked public posts and token market cap from GeckoTerminal and DexScreener price data with on-chain supply.",
    trackingNote:
      `${CALLER_PRICE_TRACKING_NOTE} Entry MC uses the market cap at post time; peak uses price candles from call time forward. Market cap = price × total on-chain supply, so tokens with locked or vesting supply may show closer to FDV.`,
    priceTrackingRule: CALLER_PRICE_TRACKING_RULE,
    priceDataSource: CALLER_PRICE_DATA_SOURCE,
  });
});

router.get("/access", requireUser, async (req, res, next) => {
  try {
    assertCallersModule();
    const user = currentUser(req);
    const access = await callerAlphaProForProfile(user.id);
    res.json({
      ok: true,
      alphaPro: access.alphaPro,
      tokenBalance: access.tokenBalance,
      minTokens: config.RHIVE_CALLER_ALPHA_MIN_TOKENS,
      mint: config.RHIVE_MINT_ADDRESS ?? null,
      feedDelayMinutes: config.RHIVE_CALLER_FEED_DELAY_MINUTES,
      rhiveJupiterUrl: config.RHIVE_MINT_ADDRESS
        ? `https://jup.ag/swap/USDC-${config.RHIVE_MINT_ADDRESS}`
        : null,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/leaderboard", attachOptionalUser, callersReadLimiter, async (req, res, next) => {
  try {
    assertCallersModule();
    const alphaPro = req.user ? (await callerAlphaForRequest(req.user.id)).alphaPro : false;

    const period = parseLeaderboardPeriod(typeof req.query.period === "string" ? req.query.period : undefined);
    const periodMeta = leaderboardPeriodMeta(period);
    res.setHeader(
      "Cache-Control",
      `public, max-age=${periodMeta.cacheSeconds}, stale-while-revalidate=${periodMeta.cacheSeconds * 2}`,
    );

    const verifiedOnly = req.query.verified === "true";
    const rhiveOnly = req.query.rhiveVerified === "true";
    const platformRaw = typeof req.query.platform === "string" ? req.query.platform : undefined;
    const platform = platformRaw === "x" || platformRaw === "telegram" ? platformRaw : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";

    const entries = await loadCallerLeaderboardEntries(period, {
      verifiedOnly,
      rhiveOnly,
      platform,
      q,
    });
    const measurementPending =
      entries.length > 0 && entries.every((e) => (e.stats?.rank ?? null) === null);
    const rankedCallerCount = entries.filter((e) => (e.stats?.rank ?? null) !== null).length;
    const maxAlphaScore = entries.reduce(
      (max, e) => Math.max(max, e.stats?.alphaScore ?? 0),
      0,
    );

    res.json({
      ok: true,
      period,
      periodLabel: periodMeta.label,
      alphaPro,
      measurementPending,
      /** Rows are sorted by alpha score (desc). Ranked rows have non-null stats.rank. */
      leaderboardSort: "alpha_score_desc",
      rankedCallerCount,
      maxAlphaScore: maxAlphaScore > 0 ? maxAlphaScore : null,
      /** Plot Strength + Alpha leaders from entries sorted by alpha — not board row index. */
      chartLeaderCount: 8,
      entries,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/feed", attachOptionalUser, callersReadLimiter, publicCacheSeconds(20), async (req, res, next) => {
  try {
    assertCallersModule();
    const profileId = req.user?.id;
    const alphaPro = profileId ? (await callerAlphaForRequest(profileId)).alphaPro : false;

    const verifiedOnly = req.query.verified === "true";
    const rhiveOnly = req.query.rhiveVerified === "true";
    const confluence = req.query.confluence === "true";
    if (confluence && !alphaPro) {
      throw new HttpError(403, "Alpha Pro required for confluence filter");
    }

    const row = await supabase
      .from("caller_calls")
      .select("*, callers!inner(handle, platform, is_rhive_verified, is_identity_verified, avatar_url, display_name, is_demo, is_hidden)")
      .eq("moderation_status", "published")
      .order("called_at", { ascending: false })
      .limit(300);
    if (row.error) throwDb(row.error, "load caller feed");

    let rows = demoCallerFilter(row.data ?? [])
      .filter((r) => (r.callers as Record<string, unknown>).is_hidden !== true)
      .filter((r) => isPublicCallerCallRow(r as Record<string, unknown>));
    if (verifiedOnly) {
      rows = rows.filter((r) => (r.callers as Record<string, unknown>).is_identity_verified === true);
    }
    if (rhiveOnly) {
      rows = rows.filter((r) => (r.callers as Record<string, unknown>).is_rhive_verified === true);
    }

    if (confluence) {
      const byCa = new Map<string, number>();
      for (const r of rows) {
        const ca = r.token_ca as string;
        byCa.set(ca, (byCa.get(ca) ?? 0) + 1);
      }
      rows = rows.filter((r) => (byCa.get(r.token_ca as string) ?? 0) >= 2);
    }

    const calls = rows.map((r) => {
      const caller = r.callers as Record<string, unknown>;
      return {
        ...mapCallRow(r as Record<string, unknown>, { alphaPro, feedDelayMs: CALLER_FEED_DELAY_MS }),
        caller: {
          handle: caller.handle as string,
          displayName: (caller.display_name as string | null) ?? (caller.handle as string),
          platform: caller.platform as string,
          rhiveVerified: caller.is_rhive_verified === true,
          identityVerified: caller.is_identity_verified === true,
          avatarUrl: (caller.avatar_url as string | null) ?? null,
        },
      };
    });

    res.json({
      ok: true,
      alphaPro,
      profileId: profileId ?? null,
      feedDelayMinutes: config.RHIVE_CALLER_FEED_DELAY_MINUTES,
      calls,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/by-handle/:handle", attachOptionalUser, callersReadLimiter, publicCacheSeconds(60), async (req, res, next) => {
  try {
    assertCallersModule();
    const alphaPro = req.user ? (await callerAlphaForRequest(req.user.id)).alphaPro : false;

    const handle = normalizeCallerHandle(req.params.handle);
    const callerRow = await supabase.from("callers").select("*").eq("handle", handle).maybeSingle();
    if (callerRow.error) throwDb(callerRow.error, "load caller");
    if (!callerRow.data || (callerRow.data.is_demo && !includeDemoRows()) || callerRow.data.is_hidden) {
      throw new HttpError(404, "Caller not found");
    }

    const statsRow = await supabase
      .from("caller_stats")
      .select("*")
      .eq("caller_id", callerRow.data.id)
      .maybeSingle();
    if (statsRow.error) throwDb(statsRow.error, "load caller stats");

    const callsRow = await supabase
      .from("caller_calls")
      .select("*")
      .eq("caller_id", callerRow.data.id)
      .eq("moderation_status", "published")
      .order("called_at", { ascending: false })
      .limit(300);
    if (callsRow.error) throwDb(callsRow.error, "load caller calls");

    const calls = demoCallerFilter(callsRow.data ?? [])
      .filter((c) => isPublicCallerCallRow(c as Record<string, unknown>))
      .map((c) => mapCallRow(c as Record<string, unknown>, { alphaPro, feedDelayMs: CALLER_FEED_DELAY_MS }));

    /** Same aggregation + rank as GET /leaderboard?period=all so profile and board always agree. */
    const boardEntry = await loadCallerAllTimeEntry(callerRow.data.id as string);
    const caller = boardEntry
      ? boardEntry
      : mapCallerRow(callerRow.data as Record<string, unknown>, statsRow.data as Record<string, unknown>);

    res.json({
      ok: true,
      caller,
      calls,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/calls", requireUser, callersIngestLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const result = await ingestCallerCall(user.id, req.body);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

const claimSchema = z.object({ handle: z.string().min(1).max(64) }).strict();

router.post("/claim", requireUser, async (req, res, next) => {
  try {
    assertCallersModule();
    const user = currentUser(req);
    const body = parseBody(claimSchema, req.body ?? {});
    const handle = normalizeCallerHandle(body.handle);
    const wallet = await requireProfileWallet(user.id);

    const profile = await supabase.from("profiles").select("x_username").eq("id", user.id).maybeSingle();
    if (profile.error) throwDb(profile.error, "profile for claim");
    const profileX = normalizeXUsername(profile.data?.x_username as string | null);
    const identityOk = profileX !== null && profileX === handle;

    const caller = await supabase.from("callers").select("id, platform").eq("handle", handle).maybeSingle();
    if (caller.error) throwDb(caller.error, "lookup caller for claim");
    if (!caller.data) throw new HttpError(404, "Caller profile not found — submit a call first");

    const snap = await resolveRhiveTierForWallet(wallet, { skipCache: true });
    const rhiveOk = snap.tokenBalance >= config.RHIVE_CALLER_ALPHA_MIN_TOKENS;

    const patch = await supabase
      .from("callers")
      .update({
        profile_id: user.id,
        claimed_at: new Date().toISOString(),
        verified_wallet: wallet,
        is_identity_verified: identityOk,
        is_rhive_verified: rhiveOk,
      })
      .eq("id", caller.data.id);
    if (patch.error) throwDb(patch.error, "claim caller");

    res.json({
      ok: true,
      handle,
      walletAddress: wallet,
      tokenBalance: snap.tokenBalance,
      identityVerified: identityOk,
      rhiveVerified: rhiveOk,
      minTokens: config.RHIVE_CALLER_ALPHA_MIN_TOKENS,
    });
  } catch (error) {
    next(error);
  }
});

const reportSchema = z
  .object({
    callId: z.string().uuid().optional(),
    callerId: z.string().uuid().optional(),
    reason: z.string().min(8).max(500),
  })
  .strict();

router.post("/reports", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(reportSchema, req.body ?? {});
    if (!body.callId && !body.callerId) {
      throw new HttpError(400, "callId or callerId is required");
    }
    const inserted = await supabase.from("caller_reports").insert({
      call_id: body.callId ?? null,
      caller_id: body.callerId ?? null,
      reporter_profile_id: user.id,
      reason: body.reason,
    });
    if (inserted.error) throwDb(inserted.error, "caller report");
    await notifyCallerAdmin(`<b>Callers — report</b>\n${body.reason.slice(0, 300)}`);
    res.status(201).json({ ok: true });
  } catch (error) {
    next(error);
  }
});

export default router;