export type SupportCategoryId =
  | "account_login"
  | "wallet_payouts"
  | "change_wallet"
  | "eligibility"
  | "rhive_perks"
  | "rhive_token"
  | "verified_callers"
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
      "Describe the sign-in issue (X login on raidhive.xyz). Include your RaidHive profile id from Settings if you know it. Never share passwords or seed phrases.",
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
    prompt:
      "What step failed (X check, cooldown, checklist item)? Include the X username linked on your RaidHive profile (plain text, not a Telegram tag).",
  },
  {
    id: "rhive_perks",
    label: "$RHIVE perks (bounties)",
    prompt:
      "RaidHive Bounty perks (Settings → enable perks, tier sync, boosted USDC rates). Include linked wallet public address and what you expected vs what happened. Never share seed phrases.",
  },
  {
    id: "rhive_token",
    label: "$RHIVE token & buybacks",
    prompt:
      "token.raidhive.xyz — swaps, balances, weekly buyback receipts, or vesting/LP questions. Include wallet public address and tx signatures if you have them. Never share seed phrases.",
  },
  {
    id: "verified_callers",
    label: "Verified Callers",
    prompt:
      "raidhive.xyz/callers — submit/claim handle, 2,500 $RHIVE submit bond, Alpha Pro (250k $RHIVE), feed delay, pending review, or report abuse. Include caller handle, call id or tx signature if relevant. Never share seed phrases.",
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
    prompt:
      "Company or project, what you're proposing, and how to reach you on X (username only — do not use the @ symbol).",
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
export const SUPPORT_BACK_CALLBACK = "sup:back";

export function categoryCallbackData(id: SupportCategoryId): string {
  return `${SUPPORT_CALLBACK_PREFIX}${id}`;
}

export function parseCategoryCallbackData(data: string): SupportCategoryId | null {
  if (!data.startsWith(SUPPORT_CALLBACK_PREFIX)) return null;
  const id = data.slice(SUPPORT_CALLBACK_PREFIX.length);
  return supportCategoryById(id) ? (id as SupportCategoryId) : null;
}

export function parseSupportMenuCallback(data: string): SupportCategoryId | "back" | null {
  if (data === SUPPORT_BACK_CALLBACK) return "back";
  const categoryId = parseCategoryCallbackData(data);
  return categoryId ?? null;
}