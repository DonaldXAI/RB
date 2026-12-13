import { config } from "../../config.js";
import { EA_SUB_USDC_DISCOUNTED, EA_SUB_USDC_STANDARD } from "./constants.js";

export function earlyAdoptersConfig() {
  return {
    rewardsEnabled: config.EARLY_ADOPTERS_REWARDS_ENABLED === true,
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