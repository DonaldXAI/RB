/** Compliant creator bounty categories (no paid engagement on third-party posts). */
export const BOUNTY_CATEGORIES = [
  "original_thread_or_article",
  "creative_media",
  "product_testing_feedback",
  "research_and_translation",
  "community_content",
] as const;

export type BountyCategory = (typeof BOUNTY_CATEGORIES)[number];

export const BOUNTY_CATEGORY_LABELS: Record<BountyCategory, string> = {
  original_thread_or_article: "Original thread or article",
  creative_media: "Creative media (graphic, video, meme)",
  product_testing_feedback: "Product testing & feedback (in-app)",
  research_and_translation: "Research or translation",
  community_content: "Community tutorial or guide",
};

export function isBountyCategory(value: string): value is BountyCategory {
  return (BOUNTY_CATEGORIES as readonly string[]).includes(value);
}

/** Categories that may optionally include a voluntary public X post link as proof. */
export const CATEGORIES_MAY_USE_X_POST: ReadonlySet<BountyCategory> = new Set([
  "original_thread_or_article",
  "creative_media",
  "community_content",
]);