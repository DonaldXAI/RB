const WALLET_ENV = "1t7Yeg2cc5Mgk5HgahmmDaXxTxx1DPywUfcHh4MoE5F";

const defaults: Record<string, string> = {
  PORT: "4000",
  NODE_ENV: "test",
  FRONTEND_ORIGIN: "http://localhost:3000",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  HELIUS_API_KEY: "test-helius-key",
  ESCROW_WALLET_ADDRESS: WALLET_ENV,
  REVENUE_WALLET_ADDRESS: WALLET_ENV,
  USDC_MINT_ADDRESS: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  OFFICIAL_X_USERNAME: "RaidHiveXYZ",
  OPENAI_API_KEY: "sk-test-openai-key-for-unit-tests",
  TELEGRAM_BOT_TOKEN: "000000000:TEST_TELEGRAM_BOT_TOKEN_VALUE",
  TELEGRAM_CHANNEL_ID: "-1001234567890",
};

/** Sets unit-test env defaults before config modules are imported. */
export function applyCherryTestEnv(): void {
  for (const [key, value] of Object.entries(defaults)) {
    if (!process.env[key]) process.env[key] = value;
  }
}
