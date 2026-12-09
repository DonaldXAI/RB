import type { BountyCategory } from "./bountyCategories.js";
import { CATEGORIES_MAY_USE_X_POST } from "./bountyCategories.js";
import { isXStatusUrl } from "../services/xOfficial.js";

/** Sponsorship disclosure is required only for voluntary public X posts, not in-app deliverables. */
export function submissionRequiresPublicDisclosure(input: {
  campaignRequiresXPost: boolean;
  bountyCategory: BountyCategory;
  deliverableUrl?: string | null;
}): boolean {
  const url = (input.deliverableUrl ?? "").trim();
  if (url && isXStatusUrl(url)) return true;
  if (input.campaignRequiresXPost && CATEGORIES_MAY_USE_X_POST.has(input.bountyCategory)) return true;
  return false;
}

const DISCLOSURE_PATTERN =
  /\b(#ad\b|#sponsored\b|#paidpartnership\b|sponsored\b|paid\s+partnership|paid\s+partnership\s+label|partner(ship)?\s+with)\b/i;

export function textIncludesSponsorshipDisclosure(text: string): boolean {
  return DISCLOSURE_PATTERN.test(text);
}