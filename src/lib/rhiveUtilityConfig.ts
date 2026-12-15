import { config } from "../config.js";

/** Public $RHIVE utility + security thresholds for clients. */
export function publicRhiveUtilityConfig() {
  return {
    eligibilityRecheck: {
      requiresProfileWallet: true,
      oneWalletPerAccount: true,
      balanceMode: "current_on_chain_at_verify",
      doesNotAutoPassEligibility: true,
      baseCooldownDays: 10,
      usd48h: config.RHIVE_X_RECHECK_USD_TIER1,
      usd24h: config.RHIVE_X_RECHECK_USD_TIER2,
      usdInstant: config.RHIVE_X_RECHECK_USD_TIER3,
      maxChecksPerUtcDay: config.RHIVE_X_RECHECK_MAX_PER_DAY,
    },
    earlyAdoptersApply: {
      /** Required to submit tester application (fresh on-chain at apply). */
      minApplyUsd: config.RHIVE_EA_APPLY_MIN_USD,
      /** Hold at least this USD for priority review queue (can be ≤ minApplyUsd). */
      priorityReviewUsd: config.RHIVE_EA_PRIORITY_USD,
    },
    founderCompliance: {
      /** Gold + perks: campaigns needing admin review sort to the front of the queue. */
      goldPerksQueueBoost: config.RHIVE_FOUNDER_GOLD_COMPLIANCE_PRIORITY,
    },
    adBannerQueue: {
      /** Gold + perks: higher queue_priority when slot is full (see confirm booking). */
      goldPerksPriority: config.RHIVE_AD_QUEUE_PRIORITY_GOLD,
      silverPerksPriority: config.RHIVE_AD_QUEUE_PRIORITY_SILVER,
    },
    leaderboard: {
      /** Gold + perks opt-in: show rhiveGoldSpotlight on public leaderboard. */
      goldSpotlightEnabled: true,
    },
    buybackTransparency: {
      publicReceiptLimit: 24,
    },
    callerAnalytics: {
      route: "/callers",
      alphaProMinTokens: config.RHIVE_CALLER_ALPHA_MIN_TOKENS,
      feedDelayMinutes: config.RHIVE_CALLER_FEED_DELAY_MINUTES,
      mint: config.RHIVE_MINT_ADDRESS ?? "63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx",
    },
    security: {
      minDaysVerifiedBeforeFirstPayout: config.MIN_DAYS_VERIFIED_BEFORE_PAYOUT,
      eligibilityAiReviewsMaxPerUtcDay: config.ELIGIBILITY_AI_REVIEWS_MAX_PER_UTC_DAY,
      perksRevalidatedOnBountySubmit: true,
      perksRevalidatedOnPayoutRequest: true,
    },
  };
}