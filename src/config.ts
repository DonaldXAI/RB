import "dotenv/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";

if (typeof globalThis.WebSocket === "undefined") {
  globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;
}
import bs58 from "bs58";
import { createOpenAiClient } from "./lib/openAiClient.js";
import { z } from "zod";
import { BOUNTY_CATEGORIES, type BountyCategory } from "./lib/bountyCategories.js";
import { rhiveFounderFeeDiscountRate, type RhiveTier } from "./lib/rhiveTier.js";
import { assertKeylessEnvironment, assertProductionOrigins } from "./security/keylessEnv.js";

export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive(),
  FRONTEND_ORIGIN: z.string().min(1),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  HELIUS_API_KEY: z.string().min(1),
  ESCROW_WALLET_ADDRESS: z.string().min(32),
  REVENUE_WALLET_ADDRESS: z.string().min(32),
  USDC_MINT_ADDRESS: z.string().min(32).default(MAINNET_USDC_MINT),
  /** Official X API v2 app-only bearer (developer.x.com). Required for eligibility; optional at boot so deploy is not blocked. */
  X_API_BEARER_TOKEN: z.string().min(10).optional(),
  OFFICIAL_X_USERNAME: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_CHANNEL_ID: z.string().min(1),
  /** Public channel @name without @ (e.g. RaidHive) for support bot copy + links */
  TELEGRAM_CHANNEL_USERNAME: z.string().min(1).optional(),
  ADMIN_TELEGRAM_CHAT_ID: z.string().min(1).optional(),
  /** setWebhook secret_token — header X-Telegram-Bot-Api-Secret-Token */
  TELEGRAM_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** @username without @ — for t.me links on the frontend */
  TELEGRAM_BOT_USERNAME: z.string().min(3).optional(),
  /** Comma-separated https origins (e.g. Lovable preview URLs). */
  CORS_EXTRA_ORIGINS: z.string().optional().default(""),
  /** Set when $RHIVE CA is live on mainnet. Tier checks stay disabled until set. */
  RHIVE_MINT_ADDRESS: z.string().min(32).optional(),
  RHIVE_SILVER_USD: z.coerce.number().positive().default(50),
  RHIVE_GOLD_USD: z.coerce.number().positive().default(250),
  /** $RHIVE USD on profile wallet — faster X eligibility re-check (not auto-verify). */
  RHIVE_X_RECHECK_USD_TIER1: z.coerce.number().positive().default(5),
  RHIVE_X_RECHECK_USD_TIER2: z.coerce.number().positive().default(10),
  RHIVE_X_RECHECK_USD_TIER3: z.coerce.number().positive().default(20),
  RHIVE_X_RECHECK_MAX_PER_DAY: z.coerce.number().int().positive().max(10).default(3),
  RHIVE_EA_PRIORITY_USD: z.coerce.number().positive().default(5),
  /** Minimum $RHIVE USD on profile wallet to apply as Early Adopter tester. */
  RHIVE_EA_APPLY_MIN_USD: z.coerce.number().positive().default(100),
  RHIVE_FOUNDER_GOLD_COMPLIANCE_PRIORITY: z.coerce.number().int().min(0).max(100).default(10),
  RHIVE_AD_QUEUE_PRIORITY_GOLD: z.coerce.number().int().default(20),
  RHIVE_AD_QUEUE_PRIORITY_SILVER: z.coerce.number().int().default(10),
  /** /callers Alpha Pro: min $RHIVE token balance (not USD tier). */
  RHIVE_CALLER_ALPHA_MIN_TOKENS: z.coerce.number().positive().default(250_000),
  RHIVE_CALLER_FEED_DELAY_MINUTES: z.coerce.number().int().min(0).max(240).default(60),
  RHIVE_CALLER_SUBMIT_BOND_TOKENS: z.coerce.number().positive().default(2500),
  RHIVE_CALLER_SUBMIT_BOND_BURN_PCT: z.coerce.number().int().min(0).max(100).default(50),
  RHIVE_CALLER_BOND_ESCROW_WALLET: z.string().min(32).optional(),
  /** Base58-encoded secret key for bond escrow (hot wallet). Not named *PRIVATE_KEY* (keyless env guard). */
  RHIVE_CALLER_BOND_ESCROW_SIGNER: z.string().min(32).optional(),
  CALLER_MIN_LIQUIDITY_USD: z.coerce.number().nonnegative().default(10_000),
  /** Pools below this USD liquidity are ignored for MC (market boards often use ~$1k). */
  CALLER_MIN_POOL_LIQUIDITY_USD: z.coerce.number().nonnegative().default(1_000),
  CALLER_MIN_PAIR_AGE_MINUTES: z.coerce.number().int().nonnegative().default(60),
  /**
   * no-birdeye: caller pricing = GeckoTerminal pool OHLCV (entry / peak / chart, price x on-chain supply)
   * + DexScreener (current MC, liquidity) + Helius RPC (supply, mint/freeze authority, uses HELIUS_API_KEY)
   * + Jupiter Price API (current price backup). BIRDEYE_API_KEY is no longer read.
   */
  GECKOTERMINAL_BASE_URL: z.string().url().default("https://api.geckoterminal.com/api/v2"),
  /** Minimum gap between GeckoTerminal requests (free public API is ~30 req/min; 2500 ms = 24/min). */
  GECKOTERMINAL_MIN_INTERVAL_MS: z.coerce.number().int().min(200).default(2500),
  /** Retries on HTTP 429 / 5xx / network errors (exponential backoff, honours Retry-After). */
  GECKOTERMINAL_MAX_RETRIES: z.coerce.number().int().min(0).max(8).default(4),
  /** Background caller price/peak refresh interval (minutes). Public page loads never call price APIs. */
  CALLER_PRICE_REFRESH_MINUTES: z.coerce.number().int().min(5).max(120).default(15),
  /** Candle-based peak refresh only for tracked, non-rug calls up to this age (days). */
  CALLER_PEAK_REFRESH_MAX_AGE_DAYS: z.coerce.number().int().positive().default(14),
  /** "false" disables candle-based peak refresh (peaks then only rise from trusted live MC, as before). */
  CALLER_PEAK_REFRESH_FROM_CHART: z.string().optional(),
  /** Soft time budget per refresh pass for chart (GeckoTerminal) work; remaining rows are picked up next pass. */
  CALLER_CHART_PASS_BUDGET_SECONDS: z.coerce.number().int().min(30).default(600),
  /** Cap peak/entry multiple from chart backfill (blocks LAURA/BEAT-style spikes). */
  CALLER_MAX_PEAK_MULTIPLE: z.coerce.number().positive().default(150),
  CALLERS_SHOW_DEMO: z.string().optional(),
  /** Optional: chart-close sustain for winAudit only (display win uses peak 2×). */
  CALLER_WIN_SUSTAIN_MINUTES: z.coerce.number().int().nonnegative().default(5),
  /** Peak ≥ entry × this multiple counts as a win when not rugged (market default 2×). */
  CALLER_WIN_PEAK_MULTIPLE: z.coerce.number().positive().default(2),
  /** Days to track peak MC before marking call completed. */
  CALLER_TRACKING_DAYS: z.coerce.number().int().positive().default(7),
  /** Minimum minutes between GeckoTerminal OHLCV re-chart attempts for a flat / unpriced call (x4 after tracking window). */
  CALLER_CHART_RETRY_COOLDOWN_MINUTES: z.coerce.number().int().positive().default(360),
  /**
   * fixed9: when the chart (GeckoTerminal OHLCV x supply) gives a call-time open that differs from the stored entry by more than this
   * ratio (either direction), the chart entry replaces the stored entry even if the chart is flat.
   * Catches Dex-seeded entries such as PUMPC (stored 22,734 = frozen pump.fun bonding-curve MC).
   */
  CALLER_CHART_ENTRY_MISMATCH_RATIO: z.coerce.number().min(1.05).default(1.5),
  /** fixed9: a spot (today) MC on an untracked call is shown only if observed within this many minutes. */
  CALLER_SPOT_MC_MAX_AGE_MINUTES: z.coerce.number().int().positive().default(180),
  /** fixed9: spot MC below this is treated as junk and never shown (e.g. max $0.77, placeholder $1). */
  CALLER_SPOT_MC_MIN_USD: z.coerce.number().nonnegative().default(100),
  /** Leaderboard rank requires at least this many measured calls (market norm ~5). */
  CALLER_MIN_QUALITY_CALLS_FOR_RANK: z.coerce.number().int().positive().default(5),
  MIN_DAYS_VERIFIED_BEFORE_PAYOUT: z.coerce.number().int().min(0).max(30).default(1),
  ELIGIBILITY_AI_REVIEWS_MAX_PER_UTC_DAY: z.coerce.number().int().positive().max(20).default(5),
  /** Pools at or above this USDC need admin compliance approval before deposit. */
  CAMPAIGN_ADMIN_REVIEW_MIN_USDC: z.coerce.number().positive().default(500),
  EARLY_ADOPTERS_REWARDS_ENABLED: z.string().optional(),
  X_OAUTH_CLIENT_ID: z.string().optional(),
  X_OAUTH_CLIENT_SECRET: z.string().optional(),
  EARLY_ADOPTERS_OAUTH_CALLBACK: z.string().optional(),
  EA_WEBHOOK_SECRET: z.string().optional(),
  /** SPL USDC destination for EA founder beta-reward top-ups (not subscription revenue). Required when EARLY_ADOPTERS_REWARDS_ENABLED=true. */
  EA_BETA_REWARDS_WALLET_ADDRESS: z.string().min(32).optional(),
  /** Cherry mini-app id (portal listing). Required for POST /api/auth/cherry. */
  CHERRY_APP_ID: z.string().uuid().optional(),
});

function parseCorsExtraOrigins(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function publicAddress(value: string, name: string): string {
  const trimmed = value.trim();
  if (/\s/.test(trimmed)) throw new Error(`${name} must be a public wallet address`);
  try {
    const decoded = bs58.decode(trimmed);
    if (decoded.length !== 32) throw new Error("wrong length");
    return new PublicKey(decoded).toBase58();
  } catch {
    throw new Error(`${name} is not a Solana public wallet address`);
  }
}

function loadConfig() {
  assertKeylessEnvironment(process.env);
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment:\n${fields}`);
  }

  const data = parsed.data;
  const usdcMint = publicAddress(data.USDC_MINT_ADDRESS, "USDC_MINT_ADDRESS");
  if (usdcMint !== MAINNET_USDC_MINT) {
    throw new Error(`USDC_MINT_ADDRESS must be mainnet USDC (${MAINNET_USDC_MINT})`);
  }
  const corsExtraOrigins: string[] = [];
  for (const origin of parseCorsExtraOrigins(data.CORS_EXTRA_ORIGINS ?? "")) {
    if (!origin.startsWith("https://")) {
      throw new Error(`CORS_EXTRA_ORIGINS entries must use https:// (${origin})`);
    }
    corsExtraOrigins.push(origin);
  }
  assertProductionOrigins(data.FRONTEND_ORIGIN, corsExtraOrigins);

  if (process.env.NODE_ENV === "production" && !data.ADMIN_TELEGRAM_CHAT_ID) {
    console.warn("[config] ADMIN_TELEGRAM_CHAT_ID is unset; escrow underfunding and support tickets will only appear in logs");
  }
  if (process.env.NODE_ENV === "production" && !data.TELEGRAM_WEBHOOK_SECRET?.trim()) {
    console.warn("[config] TELEGRAM_WEBHOOK_SECRET is unset; Telegram support webhook will reject requests in production");
  }
  if (!data.X_API_BEARER_TOKEN?.trim()) {
    console.warn(
      "[config] X_API_BEARER_TOKEN is unset; eligibility and official tweet reads return 503 until you set it on Render",
    );
  }

  const rhiveMintRaw = data.RHIVE_MINT_ADDRESS?.trim();
  const RHIVE_MINT_ADDRESS = rhiveMintRaw ? publicAddress(rhiveMintRaw, "RHIVE_MINT_ADDRESS") : undefined;
  if (data.RHIVE_GOLD_USD <= data.RHIVE_SILVER_USD) {
    throw new Error("RHIVE_GOLD_USD must be greater than RHIVE_SILVER_USD");
  }
  if (
    data.RHIVE_X_RECHECK_USD_TIER1 >= data.RHIVE_X_RECHECK_USD_TIER2 ||
    data.RHIVE_X_RECHECK_USD_TIER2 >= data.RHIVE_X_RECHECK_USD_TIER3
  ) {
    throw new Error(
      "RHIVE_X_RECHECK_USD tiers must be strictly increasing (tier1 < tier2 < tier3)",
    );
  }

  return {
    ...data,
    corsExtraOrigins,
    ESCROW_WALLET_ADDRESS: publicAddress(data.ESCROW_WALLET_ADDRESS, "ESCROW_WALLET_ADDRESS"),
    REVENUE_WALLET_ADDRESS: publicAddress(data.REVENUE_WALLET_ADDRESS, "REVENUE_WALLET_ADDRESS"),
    USDC_MINT_ADDRESS: MAINNET_USDC_MINT,
    OFFICIAL_X_USERNAME: data.OFFICIAL_X_USERNAME.trim().replace(/^@/, ""),
    RHIVE_MINT_ADDRESS,
    RHIVE_SILVER_USD: data.RHIVE_SILVER_USD,
    RHIVE_GOLD_USD: data.RHIVE_GOLD_USD,
    RHIVE_X_RECHECK_USD_TIER1: data.RHIVE_X_RECHECK_USD_TIER1,
    RHIVE_X_RECHECK_USD_TIER2: data.RHIVE_X_RECHECK_USD_TIER2,
    RHIVE_X_RECHECK_USD_TIER3: data.RHIVE_X_RECHECK_USD_TIER3,
    RHIVE_X_RECHECK_MAX_PER_DAY: data.RHIVE_X_RECHECK_MAX_PER_DAY,
    RHIVE_EA_PRIORITY_USD: data.RHIVE_EA_PRIORITY_USD,
    RHIVE_EA_APPLY_MIN_USD: data.RHIVE_EA_APPLY_MIN_USD,
    RHIVE_FOUNDER_GOLD_COMPLIANCE_PRIORITY: data.RHIVE_FOUNDER_GOLD_COMPLIANCE_PRIORITY,
    RHIVE_AD_QUEUE_PRIORITY_GOLD: data.RHIVE_AD_QUEUE_PRIORITY_GOLD,
    RHIVE_AD_QUEUE_PRIORITY_SILVER: data.RHIVE_AD_QUEUE_PRIORITY_SILVER,
    RHIVE_CALLER_ALPHA_MIN_TOKENS: data.RHIVE_CALLER_ALPHA_MIN_TOKENS,
    RHIVE_CALLER_FEED_DELAY_MINUTES: data.RHIVE_CALLER_FEED_DELAY_MINUTES,
    RHIVE_CALLER_SUBMIT_BOND_TOKENS: data.RHIVE_CALLER_SUBMIT_BOND_TOKENS,
    RHIVE_CALLER_SUBMIT_BOND_BURN_PCT: data.RHIVE_CALLER_SUBMIT_BOND_BURN_PCT,
    RHIVE_CALLER_BOND_ESCROW_WALLET: data.RHIVE_CALLER_BOND_ESCROW_WALLET?.trim()
      ? publicAddress(data.RHIVE_CALLER_BOND_ESCROW_WALLET, "RHIVE_CALLER_BOND_ESCROW_WALLET")
      : undefined,
    RHIVE_CALLER_BOND_ESCROW_SIGNER: data.RHIVE_CALLER_BOND_ESCROW_SIGNER?.trim() || undefined,
    CALLER_MIN_LIQUIDITY_USD: data.CALLER_MIN_LIQUIDITY_USD,
    CALLER_MIN_POOL_LIQUIDITY_USD: data.CALLER_MIN_POOL_LIQUIDITY_USD,
    CALLER_MIN_PAIR_AGE_MINUTES: data.CALLER_MIN_PAIR_AGE_MINUTES,
    GECKOTERMINAL_BASE_URL: data.GECKOTERMINAL_BASE_URL.replace(/\/+$/, ""),
    CALLER_PEAK_REFRESH_FROM_CHART: data.CALLER_PEAK_REFRESH_FROM_CHART?.trim().toLowerCase() !== "false",
    CALLER_MAX_PEAK_MULTIPLE: data.CALLER_MAX_PEAK_MULTIPLE,
    CALLERS_SHOW_DEMO: data.CALLERS_SHOW_DEMO === "true",
    CALLER_WIN_SUSTAIN_MINUTES: data.CALLER_WIN_SUSTAIN_MINUTES,
    CALLER_WIN_PEAK_MULTIPLE: data.CALLER_WIN_PEAK_MULTIPLE,
    CALLER_TRACKING_DAYS: data.CALLER_TRACKING_DAYS,
    CALLER_CHART_RETRY_COOLDOWN_MINUTES: data.CALLER_CHART_RETRY_COOLDOWN_MINUTES,
    CALLER_CHART_ENTRY_MISMATCH_RATIO: data.CALLER_CHART_ENTRY_MISMATCH_RATIO,
    CALLER_SPOT_MC_MAX_AGE_MINUTES: data.CALLER_SPOT_MC_MAX_AGE_MINUTES,
    CALLER_SPOT_MC_MIN_USD: data.CALLER_SPOT_MC_MIN_USD,
    CALLER_MIN_QUALITY_CALLS_FOR_RANK: data.CALLER_MIN_QUALITY_CALLS_FOR_RANK,
    callersModuleEnabled: Boolean(
      RHIVE_MINT_ADDRESS && data.RHIVE_CALLER_BOND_ESCROW_WALLET?.trim(),
    ),
    MIN_DAYS_VERIFIED_BEFORE_PAYOUT: data.MIN_DAYS_VERIFIED_BEFORE_PAYOUT,
    ELIGIBILITY_AI_REVIEWS_MAX_PER_UTC_DAY: data.ELIGIBILITY_AI_REVIEWS_MAX_PER_UTC_DAY,
    rhiveTiersEnabled: Boolean(RHIVE_MINT_ADDRESS),
    campaignAdminReviewMinUsdc: data.CAMPAIGN_ADMIN_REVIEW_MIN_USDC,
    EARLY_ADOPTERS_REWARDS_ENABLED: data.EARLY_ADOPTERS_REWARDS_ENABLED === "true",
    X_OAUTH_CLIENT_ID: data.X_OAUTH_CLIENT_ID?.trim() || undefined,
    X_OAUTH_CLIENT_SECRET: data.X_OAUTH_CLIENT_SECRET?.trim() || undefined,
    EARLY_ADOPTERS_OAUTH_CALLBACK: data.EARLY_ADOPTERS_OAUTH_CALLBACK?.trim() || undefined,
    EA_WEBHOOK_SECRET: data.EA_WEBHOOK_SECRET?.trim() || undefined,
    EA_BETA_REWARDS_WALLET_ADDRESS: data.EA_BETA_REWARDS_WALLET_ADDRESS?.trim()
      ? publicAddress(data.EA_BETA_REWARDS_WALLET_ADDRESS, "EA_BETA_REWARDS_WALLET_ADDRESS")
      : undefined,
    CHERRY_APP_ID: data.CHERRY_APP_ID?.trim() || undefined,
    TELEGRAM_WEBHOOK_SECRET: data.TELEGRAM_WEBHOOK_SECRET?.trim() || undefined,
    TELEGRAM_BOT_USERNAME: data.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || undefined,
    TELEGRAM_CHANNEL_USERNAME: data.TELEGRAM_CHANNEL_USERNAME?.trim().replace(/^@/, "") || "RaidHive",
  };
}

export const config = loadConfig();

if (config.EARLY_ADOPTERS_REWARDS_ENABLED && !config.EA_BETA_REWARDS_WALLET_ADDRESS) {
  console.warn(
    "[config] EARLY_ADOPTERS_REWARDS_ENABLED but EA_BETA_REWARDS_WALLET_ADDRESS is unset; beta reward deposits will return 503",
  );
}
if (!config.EA_WEBHOOK_SECRET?.trim()) {
  console.warn(
    "[config] EA_WEBHOOK_SECRET is unset; POST /api/webhooks/early-adopters will reject all callers until set",
  );
}
if (!config.CHERRY_APP_ID?.trim()) {
  console.warn(
    "[config] CHERRY_APP_ID is unset; POST /api/auth/cherry returns 503 until set on Render",
  );
}

export const GAS_FEE_USDC = 0.15;
export const MIN_PAYOUT_USDC = 2;
export const AD_PRICE_USDC = 100;
export const AD_DURATION_HOURS = 24;
/** Homepage: 3 visible banners + 3 queued (6 total). */
export const AD_VISIBLE_SLOT_COUNT = 3;
export const AD_QUEUE_SLOT_COUNT = 3;
export const AD_BANNER_SLOT_COUNT = AD_VISIBLE_SLOT_COUNT + AD_QUEUE_SLOT_COUNT;
/** UTC calendar: max banner starts per day (midnight UTC). */
export const AD_STARTS_PER_DAY = 3;
/** Bookable window: today (UTC) through today + (AD_SCHEDULE_DAYS - 1). */
export const AD_SCHEDULE_DAYS = 7;
export const VESTING_HOURS = 12;
export const REFERRAL_DEPOSIT_RATE = 0.02;
export const REFERRAL_VEST_BONUS_USDC = 0.05;
export const PLATFORM_FEE_RATE = 0.1;
export const USDC_DECIMALS = 6;

export const BOUNTY_CATEGORIES_EXPORT = BOUNTY_CATEGORIES;
export type { BountyCategory };

/** @deprecated Use BOUNTY_CATEGORIES — kept for DB column action_type storage name. */
export const RAID_ACTIONS = BOUNTY_CATEGORIES;
export type RaidAction = BountyCategory;

export const supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/**
 * Fresh service-role client for one-shot auth flows (e.g. verifyOtp).
 * Never reuse for app queries — verifyOtp would otherwise replace the
 * shared client's in-memory session and break RLS/service-role access.
 */
export function createEphemeralSupabase() {
  return createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export const solanaConnection = new Connection(
  `https://mainnet.helius-rpc.com/?api-key=${config.HELIUS_API_KEY}`,
  "confirmed",
);

export const openai = createOpenAiClient(config.OPENAI_API_KEY);

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function asUsdc(value: unknown): number {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 10 ** USDC_DECIMALS) / 10 ** USDC_DECIMALS;
}

export function assertWalletAddress(value: string): string {
  const trimmed = value.trim();
  if (/\s/.test(trimmed)) throw new HttpError(400, "Send a public wallet address, not a seed phrase");
  try {
    const decoded = bs58.decode(trimmed);
    if (decoded.length !== 32) throw new Error("wrong length");
    return new PublicKey(decoded).toBase58();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Wallet address is not a valid Solana public key");
  }
}

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    console.error("[validation] body", result.error.flatten());
    throw new HttpError(400, "Invalid request");
  }
  return result.data;
}

export function parseParams<T>(schema: z.ZodType<T>, params: unknown): T {
  const result = schema.safeParse(params);
  if (!result.success) {
    console.error("[validation] params", result.error.flatten());
    throw new HttpError(400, "Invalid request");
  }
  return result.data;
}

export function recalculateCampaignDepositFees(
  campaign: {
    total_budget_usdc: unknown;
    boost_fee_usdc?: unknown;
    bundle_boost_fee_usdc?: unknown;
  },
  founderRhiveTier: RhiveTier = "starter",
): { escrowUsdc: number; platformFeeUsdc: number; boostFeeUsdc: number; revenueUsdc: number } {
  const escrowUsdc = asUsdc(campaign.total_budget_usdc);
  const listPlatformFee = asUsdc(escrowUsdc * PLATFORM_FEE_RATE);
  const platformFeeUsdc = asUsdc(listPlatformFee * (1 - rhiveFounderFeeDiscountRate(founderRhiveTier)));
  const bundle = campaign.bundle_boost_fee_usdc ?? campaign.boost_fee_usdc ?? 0;
  const boostFeeUsdc = asUsdc(bundle);
  return {
    escrowUsdc,
    platformFeeUsdc,
    boostFeeUsdc,
    revenueUsdc: asUsdc(platformFeeUsdc + boostFeeUsdc),
  };
}

export function clientIp(req: { ip?: string; headers: Record<string, unknown> }): string | null {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length) return forwarded.split(",")[0]?.trim() ?? null;
  if (Array.isArray(forwarded) && forwarded[0]) return String(forwarded[0]).split(",")[0]?.trim() ?? null;
  return req.ip ?? null;
}

const DB_MESSAGES: Record<string, { status: number; message: string }> = {
  BUDGET_NOT_RESERVED: { status: 409, message: "Campaign budget is no longer available" },
  NOT_OWNER: { status: 403, message: "You do not own this campaign" },
  NOT_AWAITING_DEPOSIT: { status: 409, message: "Campaign is not awaiting a deposit" },
  NOT_EXPIRED: { status: 409, message: "Campaign has not ended" },
  NOT_REFUNDABLE: { status: 409, message: "Campaign cannot be refunded" },
  FEE_EXCEEDS_BUDGET: { status: 400, message: "Remaining budget does not cover the 0.15 USDC network fee" },
  REFUND_ALREADY_QUEUED: { status: 409, message: "A refund is already queued for this campaign" },
  WALLET_REQUIRED: { status: 400, message: "No public wallet is linked to this profile" },
  FOUNDER_WALLET_REQUIRED: {
    status: 400,
    message: "Link your Solana payout wallet on Creator Dashboard before verifying this deposit.",
  },
  DEPOSIT_SENDER_MISMATCH: {
    status: 403,
    message: "This deposit was not sent from your linked payout wallet.",
  },
  PROFILE_NOT_FOUND: { status: 404, message: "Profile not found" },
  BANNED: { status: 403, message: "This profile is banned" },
  TOO_MANY_STRIKES: { status: 403, message: "Payouts are locked after 3 strikes" },
  INSUFFICIENT_AVAILABLE: { status: 400, message: "Available balance is too low" },
  NET_NOT_POSITIVE: { status: 400, message: "Payout does not cover the network fee" },
  PAYOUT_NOT_QUEUED: { status: 409, message: "Payout request is no longer queued" },
  TX_USED: { status: 409, message: "Transaction signature was already used" },
  SUBMISSION_NOT_FOUND: { status: 404, message: "Submission not found" },
  ALREADY_VERIFIED: { status: 409, message: "Submission is already verified" },
  NO_PAYOUT_AMOUNT: { status: 409, message: "Submission has no payout amount to approve" },
  PENDING_TOO_LOW: { status: 409, message: "Pending balance is lower than this submission" },
  AD_NOT_FOUND: { status: 404, message: "Ad banner not found" },
  BAD_FIELD: { status: 400, message: "Unknown ad counter" },
  BAD_ACTION: { status: 400, message: "Unknown moderation action" },
  BAD_DECISION: { status: 400, message: "Unknown decision" },
  SELF_REFERRAL: { status: 409, message: "Referral bonus was not applied" },
  RESERVATION_NOT_FOUND: { status: 404, message: "Ad reservation not found" },
  RESERVATION_EXPIRED: { status: 409, message: "Ad reservation has expired" },
  RESERVATION_IN_USE: { status: 409, message: "Ad slot is temporarily reserved" },
  AD_SLOTS_FULL: { status: 409, message: "All ad spaces are booked. Try again when a slot opens." },
  AD_DAY_FULL: { status: 409, message: "That day is full. Pick another date within the next 7 days (UTC)." },
  AD_DATE_OUT_OF_RANGE: {
    status: 400,
    message: "Start date must be within the next 7 days (UTC), starting today.",
  },
  START_DATE_REQUIRED: { status: 400, message: "Pick a start date before reserving." },
  START_DATE_MISMATCH: { status: 400, message: "Start date does not match your reservation." },
};

export function throwDb(error: { message: string; code?: string }, scope: string): never {
  console.error(`[db] ${scope}: ${error.message}`);
  const msg = error.message.toLowerCase();
  if (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    (msg.includes("column") && msg.includes("does not exist")) ||
    msg.includes("could not find the")
  ) {
    throw new HttpError(503, "Service temporarily unavailable. Try again later.");
  }
  if (msg === "forbidden" || (msg.includes("forbidden") && !msg.includes("origin"))) {
    throw new HttpError(503, "Service temporarily unavailable. Try again later.");
  }
  if (error.code === "23505") {
    if (error.message.includes("submissions_campaign_raider")) {
      throw new HttpError(409, "You already submitted a raid for this campaign");
    }
    if (error.message.includes("profiles_wallet")) {
      throw new HttpError(409, "That wallet is already linked to another profile");
    }
    if (error.message.includes("used_transactions") || error.message.includes("deposit_tx_hash") || error.message.includes("tx_signature")) {
      throw new HttpError(409, "Transaction signature was already used");
    }
    if (error.message.includes("ad_banner_one_active")) {
      throw new HttpError(409, "All visible ad spaces are full");
    }
    throw new HttpError(409, "This record already exists");
  }
  for (const [code, mapped] of Object.entries(DB_MESSAGES)) {
    if (error.message.includes(code)) throw new HttpError(mapped.status, mapped.message);
  }
  throw new HttpError(500, "Something went wrong");
}
