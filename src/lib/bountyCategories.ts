/** Web3 / meme-token creator bounty categories (original work only). */
export const BOUNTY_CATEGORIES = [
  "meme_pack",
  "lore_alpha",
  "short_video",
  "beta_test",
  "custom_task",
] as const;

export type BountyCategory = (typeof BOUNTY_CATEGORIES)[number];

/** Short labels for UI (cards, selects, history). */
export const BOUNTY_CATEGORY_LABELS: Record<BountyCategory, string> = {
  meme_pack: "Memes & stickers",
  lore_alpha: "Lore & alpha",
  short_video: "Short video",
  beta_test: "Beta testnet",
  custom_task: "Custom task",
};

/** Minimum USDC per approval on launch (founder-set rate floor). */
export const BOUNTY_CATEGORY_MIN_USDC: Record<BountyCategory, number> = {
  meme_pack: 2,
  beta_test: 2.5,
  lore_alpha: 3,
  short_video: 4,
  custom_task: 1,
};

/** Suggested default USDC per approval in launch UI. */
export const BOUNTY_CATEGORY_DEFAULT_USDC: Record<BountyCategory, number> = {
  meme_pack: 5,
  beta_test: 5,
  lore_alpha: 7,
  short_video: 8,
  custom_task: 5,
};

export function minUsdcForCategory(category: BountyCategory): number {
  return BOUNTY_CATEGORY_MIN_USDC[category];
}

export function assertRateMeetsCategoryFloor(category: BountyCategory, rateUsdc: number): void {
  const min = minUsdcForCategory(category);
  if (!Number.isFinite(rateUsdc) || rateUsdc < min) {
    const label = BOUNTY_CATEGORY_LABELS[category];
    throw new Error(`${label} payout must be at least ${min} USDC per approval`);
  }
}

export function isBountyCategory(value: string): value is BountyCategory {
  return (BOUNTY_CATEGORIES as readonly string[]).includes(value);
}

/** Funded categories for launch (legacy `campaigns.allowed_actions` column). */
export function fundedBountyCategories(
  baseRates: Partial<Record<string, number>> | Record<string, number> | null | undefined,
): BountyCategory[] {
  const rates = baseRates ?? {};
  return BOUNTY_CATEGORIES.filter((cat) => Number(rates[cat] ?? 0) > 0);
}

/** May attach a voluntary public X status URL as proof. */
export const CATEGORIES_MAY_USE_X_POST: ReadonlySet<BountyCategory> = new Set([
  "meme_pack",
  "lore_alpha",
  "short_video",
  "custom_task",
]);

/** Deliverable can be text-only (no https URL required). */
export const CATEGORIES_URL_OPTIONAL: ReadonlySet<BountyCategory> = new Set(["beta_test", "custom_task"]);