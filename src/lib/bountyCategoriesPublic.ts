import {
  BOUNTY_CATEGORIES,
  BOUNTY_CATEGORY_DEFAULT_USDC,
  BOUNTY_CATEGORY_LABELS,
  BOUNTY_CATEGORY_MIN_USDC,
  CATEGORIES_MAY_USE_X_POST,
  CATEGORIES_URL_OPTIONAL,
} from "./bountyCategories.js";
import { deliverableUrlRequired } from "./bountySubmissionPolicy.js";

/** Static category catalog (homepage / submit UI). */
export function publicBountyCategoryCatalog(requiresXPost = false) {
  return BOUNTY_CATEGORIES.map((id) => ({
    id,
    label: BOUNTY_CATEGORY_LABELS[id],
    mayUseXPost: CATEGORIES_MAY_USE_X_POST.has(id),
    urlOptional: CATEGORIES_URL_OPTIONAL.has(id),
    urlRequired: deliverableUrlRequired(id, requiresXPost),
    minUsdcPerApproval: BOUNTY_CATEGORY_MIN_USDC[id],
    defaultUsdcPerApproval: BOUNTY_CATEGORY_DEFAULT_USDC[id],
  }));
}