export const EA_NICHES = [
  "defi_trading",
  "memecoins_culture",
  "ai_agents",
  "gaming_gamefi",
  "nfts_creator",
  "payments_consumer",
  "infra_devtools",
] as const;

export type EaNiche = (typeof EA_NICHES)[number];

export const EA_DEVICES = [
  "desktop_web",
  "ios",
  "android",
  "solana_devnet_testnet",
  "telegram_mini_apps",
] as const;

export type EaDevice = (typeof EA_DEVICES)[number];

export const EA_CHECKLIST_PRESETS = [
  "wallet_connect",
  "core_user_flow",
  "edge_cases",
  "mobile_layout",
  "performance",
  "accessibility",
] as const;

export const EA_MIN_FOLLOWERS = 500;
export const EA_SAMPLE_FEEDBACK_MIN = 120;
export const EA_REPORT_MIN_CHARS = 200;
export const EA_MESSAGE_MAX_CHARS = 2000;
export const EA_GHOST_DAYS = 14;
export const EA_GHOST_STRIKE_MAX = 3;
export const EA_INVITES_PER_CYCLE = 40;
export const EA_MAX_PENDING_INVITES_FOUNDER = 10;
export const EA_MAX_ACTIVE_ACCEPTS_TESTER = 3;
export const EA_QUALIFYING_BOUNTIES = 2;
export const EA_QUALIFYING_MIN_USDC = 150;
export const EA_SUB_GRACE_HOURS = 48;
export const EA_MISSION_GRACE_DAYS = 7;
export const EA_APPROVAL_RATE_MIN_SAMPLE = 3;
export const EA_REAPPLY_DAYS = 30;

export const EA_SUB_USDC_STANDARD = 250;
export const EA_SUB_USDC_DISCOUNTED = 200;