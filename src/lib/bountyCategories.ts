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

export function isBountyCategory(value: string): value is BountyCategory {
  return (BOUNTY_CATEGORIES as readonly string[]).includes(value);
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