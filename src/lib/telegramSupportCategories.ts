export type SupportCategoryId =
  | "account_login"
  | "wallet_payouts"
  | "change_wallet"
  | "eligibility"
  | "rhive_perks"
  | "bounties"
  | "founder_launch"
  | "early_adopters"
  | "bug_error"
  | "security"
  | "partnership"
  | "press"
  | "ads"
  | "suggestions"
  | "other";

export type SupportCategory = {
  id: SupportCategoryId;
  label: string;
  prompt: string;
};

export const SUPPORT_CATEGORIES: SupportCategory[] = [
  {
    id: "account_login",
    label: "Account & login",
    prompt:
      "Describe the login issue (Google/email/OAuth). Include your RaidHive email or user id if you know it. Never share passwords or seed phrases.",
  },
  {
    id: "wallet_payouts",
    label: "Wallet & payouts",
    prompt:
      "Include your Solana payout wallet (public address only), payout amount, and tx signature if you have one. Never share your seed phrase.",
  },
  {
    id: "change_wallet",
    label: "Change payout wallet",
    prompt:
      "We cannot change wallets in Telegram alone. Explain why you need a change (old + new public addresses). You may need to verify on raidhive.xyz while signed in.",
  },
  {
    id: "eligibility",
    label: "Eligibility / verified",
    prompt: "What step failed (X check, cooldown, checklist item)? Your X @handle helps us research.",
  },
  {
    id: "rhive_perks",
    label: "$RHIVE & perks",
    prompt: "Describe sync/perks/tier issue. Include linked wallet public address (not seed phrase).",
  },
  {
    id: "bounties",
    label: "Bounties & submissions",
    prompt: "Campaign/bounty id or link, what you tried, and any error text or screenshot description.",
  },
  {
    id: "founder_launch",
    label: "Founder / launch",
    prompt: "Campaign id, deposit tx signature if any, and where you're stuck (compliance, deposit, refund).",
  },
  {
    id: "early_adopters",
    label: "Early Adopters",
    prompt: "Tester apply, founder subscription, or invite id — describe the issue briefly.",
  },
  {
    id: "bug_error",
    label: "Bug / error report",
    prompt:
      "Steps to reproduce, browser/device, wallet app, approximate time (UTC), and the exact error message.",
  },
  {
    id: "security",
    label: "Security concern",
    prompt: "Scam link, impersonation, or suspicious behavior. Do not paste private keys or seeds.",
  },
  {
    id: "partnership",
    label: "Partnership / BD",
    prompt: "Company/project, what you're proposing, and best contact email or X @handle.",
  },
  {
    id: "press",
    label: "Press / media",
    prompt: "Outlet, deadline, and topic.",
  },
  {
    id: "ads",
    label: "Ads & banners",
    prompt: "Booking id or date, payment tx if relevant, and the issue.",
  },
  {
    id: "suggestions",
    label: "Suggestions",
    prompt: "Your idea or feedback in a few sentences.",
  },
  {
    id: "other",
    label: "Other",
    prompt: "How can we help? Keep it concise.",
  },
];

const byId = new Map(SUPPORT_CATEGORIES.map((c) => [c.id, c]));

export function supportCategoryById(id: string): SupportCategory | null {
  return byId.get(id as SupportCategoryId) ?? null;
}

export const SUPPORT_CALLBACK_PREFIX = "sup:cat:";

export function categoryCallbackData(id: SupportCategoryId): string {
  return `${SUPPORT_CALLBACK_PREFIX}${id}`;
}

export function parseCategoryCallbackData(data: string): SupportCategoryId | null {
  if (!data.startsWith(SUPPORT_CALLBACK_PREFIX)) return null;
  const id = data.slice(SUPPORT_CALLBACK_PREFIX.length);
  return supportCategoryById(id) ? (id as SupportCategoryId) : null;
}