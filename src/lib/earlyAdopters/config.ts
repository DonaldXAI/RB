import { config, HttpError } from "../../config.js";
import { EA_SUB_USDC_DISCOUNTED, EA_SUB_USDC_STANDARD } from "./constants.js";

export function requireBetaRewardsWallet(): string {
  const wallet = config.EA_BETA_REWARDS_WALLET_ADDRESS;
  if (!wallet) {
    throw new HttpError(503, "Early Adopters beta rewards wallet is not configured");
  }
  return wallet;
}

export function earlyAdoptersConfig() {
  return {
    rewardsEnabled: config.EARLY_ADOPTERS_REWARDS_ENABLED === true,
    betaRewardsWalletConfigured: Boolean(config.EA_BETA_REWARDS_WALLET_ADDRESS),
    oauthConfigured: Boolean(
      config.X_OAUTH_CLIENT_ID?.trim() &&
        config.X_OAUTH_CLIENT_SECRET?.trim() &&
        config.EARLY_ADOPTERS_OAUTH_CALLBACK?.trim(),
    ),
    clientId: config.X_OAUTH_CLIENT_ID?.trim() ?? "",
    clientSecret: config.X_OAUTH_CLIENT_SECRET?.trim() ?? "",
    oauthCallback: config.EARLY_ADOPTERS_OAUTH_CALLBACK?.trim() ?? "",
    webhookSecret: config.EA_WEBHOOK_SECRET?.trim() ?? "",
    subStandardUsdc: EA_SUB_USDC_STANDARD,
    subDiscountedUsdc: EA_SUB_USDC_DISCOUNTED,
  };
}