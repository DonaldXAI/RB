import { HttpError } from "../config.js";
import { openai } from "../config.js";
import { isOpenAiUnavailable, isTransientOpenAiError } from "./openai.js";
import {
  assertRateMeetsCategoryFloor,
  BOUNTY_CATEGORIES,
  BOUNTY_CATEGORY_LABELS,
  CATEGORIES_MAY_USE_X_POST,
  type BountyCategory,
} from "../lib/bountyCategories.js";

export type BountyCampaignDraft = {
  projectName: string;
  projectBrief: string;
  deliverableRequirements: string;
  bountyRates: Partial<Record<BountyCategory, number>>;
  requiresXPost?: boolean;
  disclosureRequired?: boolean;
  complianceAcknowledged: boolean;
  /** Legacy fields rejected if present with engagement patterns */
  targetTweetId?: string | null;
  targetUsername?: string | null;
  tickerOrHashtag?: string;
  projectUrl?: string;
};

const PROHIBITED_PATTERNS: { pattern: RegExp; message: string }[] = [
  {
    pattern: /\b(like|likes|heart)\s*(for|4)\s*(pay|money|usdc|\$)/i,
    message: "Bounties cannot pay for likes or favorites.",
  },
  {
    pattern: /\b(repost|retweet|rt)\s*(for|4)\s*(pay|money|usdc|\$)/i,
    message: "Bounties cannot pay for reposts or retweets.",
  },
  {
    pattern: /\b(follow|followers?)\s*(for|4)\s*(pay|money|usdc|\$)/i,
    message: "Bounties cannot pay for follows or follower counts.",
  },
  {
    pattern: /\b(bookmark|poll\s*vote|quote\s*spam|reply\s*spam|pile[- ]?on)\b/i,
    message: "Bounties cannot request coordinated engagement or spam actions.",
  },
  {
    pattern: /https?:\/\/(x\.com|twitter\.com)\/\w+\/status\/\d+/i,
    message: "Remove target tweet URLs. Bounties must reward original work, not actions on a specific post.",
  },
  {
    pattern: /\b(copy[- ]?paste|templated?\s+repl(y|ies)|scripted\s+repl)/i,
    message: "Copy-paste or scripted replies are not allowed.",
  },
  {
    pattern: /\b(mass\s+tag|mention\s+spam|raid\s+this\s+tweet|boost\s+this\s+tweet)\b/i,
    message: "Mass-tagging or tweet-boost language is prohibited.",
  },
  {
    pattern: /\b(pinned\s+(post|tweet)|reply\s+(to|on|under)\s+(our|the)\s+(pinned|post|tweet))\b/i,
    message: "Bounties cannot require replies or engagement on a pinned or specific post.",
  },
  {
    pattern: /\b(comment\s+on\s+(our|the)\s+(post|tweet|thread)|engage\s+with\s+our\s+(post|tweet|thread))\b/i,
    message: "Bounties cannot pay for comments or engagement on the project's existing posts.",
  },
  {
    pattern: /\b(make\s+sure\s+(everyone|people|users)\s+(reply|repost|retweet|like|follow))\b/i,
    message: "Coordinated engagement instructions are not allowed in briefs.",
  },
  {
    pattern: /\b(also\s+)?(go\s+)?(reply|repost|retweet|like)\s+(to\s+)?(our|this|the)\s+(tweet|post|thread)\b/i,
    message: "Side quests that boost a specific post are not allowed.",
  },
  {
    pattern: /\b(wallet\s*drain|seed\s*phrase|private\s*key|guaranteed\s+\d+x)\b/i,
    message: "Phishing or unverified gain claims are prohibited.",
  },
  {
    pattern: /#\w+.*#\w+.*#\w+.*#\w+.*#\w+/i,
    message: "Hashtag stuffing / trending manipulation is not allowed.",
  },
];

const AI_POLICY_SYSTEM = [
  "You are RaidHive campaign compliance. The product only allows USDC bounties for ORIGINAL creator deliverables.",
  "Reject campaigns that pay for X/Twitter engagement (likes, follows, reposts, replies on someone else's tweet, bookmark, poll votes).",
  "Reject coordinated pile-ons, copy-paste comment armies, or mass tagging.",
  "Approve only educational, creative, research, translation, community guides, or in-app product feedback bounties.",
  'Return JSON: {"approved": boolean, "reasons": string[]}.',
].join(" ");

/** Skip lines that describe prohibited behavior in a rubric (not instructing founders to do it). */
function isComplianceDocumentationLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^(examples?\s*[—-]\s*reject|off-brief|reject\b|prohibited\b|do not\b|no brigading)/i.test(trimmed)) {
    return true;
  }
  if (/\b(not allowed|cannot|must not|automatic reject|fail = reject)\b/i.test(trimmed)) return true;
  return false;
}

function scanText(field: string, text: string, errors: string[]): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    if (isComplianceDocumentationLine(line)) continue;
    for (const rule of PROHIBITED_PATTERNS) {
      if (rule.pattern.test(line)) {
        errors.push(`${field}: ${rule.message}`);
        break;
      }
    }
  }
}

function complianceAiUnavailableMessage(error: unknown): string {
  if (isOpenAiUnavailable(error)) {
    return "Campaign compliance review is temporarily unavailable (OpenAI rate limit or billing). Verify OPENAI_API_KEY on Render and try again.";
  }
  return "Campaign compliance review is temporarily unavailable. Try again in a few minutes.";
}

async function runComplianceAiReview(aiInput: string): Promise<string> {
  const request = () =>
    openai.chat.completions.create({
      model: "gpt-4o-mini",
      temperature: 0,
      max_tokens: 250,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: AI_POLICY_SYSTEM },
        { role: "user", content: aiInput },
      ],
    });

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const completion = await request();
      return completion.choices[0]?.message?.content ?? "";
    } catch (error) {
      lastError = error;
      const retry = attempt < 2 && isTransientOpenAiError(error);
      console.error(
        retry ? "[compliance] OpenAI transient error, retrying" : "[compliance] AI policy check failed",
        error,
      );
      if (retry) continue;
      throw error;
    }
  }
  throw lastError ?? new Error("compliance AI failed");
}

export function assertBountyRates(bountyRates: Partial<Record<BountyCategory, number>>): void {
  let hasPositive = false;
  for (const cat of BOUNTY_CATEGORIES) {
    const rate = Number(bountyRates[cat] ?? 0);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    hasPositive = true;
    try {
      assertRateMeetsCategoryFloor(cat, rate);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Rate below category minimum";
      throw new HttpError(400, message);
    }
  }
  if (!hasPositive) {
    throw new HttpError(400, "Set at least one positive payout for a bounty category.");
  }
}

export function bountyDraftFromStoredCampaign(row: {
  project_name: string;
  project_brief?: string | null;
  brief?: string | null;
  deliverable_requirements?: string | null;
  base_rates?: Partial<Record<BountyCategory, number>> | Record<string, number> | null;
  requires_x_post?: boolean | null;
  disclosure_required?: boolean | null;
}): BountyCampaignDraft {
  const rates = (row.base_rates ?? {}) as Partial<Record<BountyCategory, number>>;
  return {
    projectName: row.project_name,
    projectBrief: (row.project_brief ?? row.brief ?? "").trim(),
    deliverableRequirements: (row.deliverable_requirements ?? row.brief ?? "").trim(),
    bountyRates: rates,
    requiresXPost: row.requires_x_post === true,
    disclosureRequired: row.disclosure_required !== false,
    complianceAcknowledged: true,
  };
}

export async function validateBountyCampaign(draft: BountyCampaignDraft): Promise<void> {
  const errors: string[] = [];

  if (!draft.complianceAcknowledged) {
    errors.push("You must confirm compliance_acknowledged: original-work bounties only (no paid X engagement).");
  }

  if (!draft.projectBrief.trim()) errors.push("projectBrief is required.");
  if (!draft.deliverableRequirements.trim()) errors.push("deliverableRequirements (rubric) is required.");

  scanText("projectName", draft.projectName, errors);
  scanText("projectBrief", draft.projectBrief, errors);
  scanText("deliverableRequirements", draft.deliverableRequirements, errors);
  if (draft.tickerOrHashtag) scanText("tickerOrHashtag", draft.tickerOrHashtag, errors);
  if (draft.projectUrl) scanText("projectUrl", draft.projectUrl, errors);

  if (draft.targetTweetId?.trim() || draft.targetUsername?.trim()) {
    errors.push("targetTweetId and targetUsername are deprecated. Remove engagement-target fields.");
  }

  try {
    assertBountyRates(draft.bountyRates);
  } catch (error) {
    if (error instanceof HttpError) errors.push(error.message);
  }

  if (draft.requiresXPost && !draft.disclosureRequired) {
    errors.push("When requiresXPost is true, disclosureRequired must be true so creators disclose sponsorship.");
  }

  if (draft.requiresXPost) {
    for (const cat of BOUNTY_CATEGORIES) {
      const rate = Number(draft.bountyRates[cat] ?? 0);
      if (rate > 0 && !CATEGORIES_MAY_USE_X_POST.has(cat)) {
        errors.push(
          `${BOUNTY_CATEGORY_LABELS[cat]} cannot be funded when Require an X post is on. Turn it off or remove that category rate.`,
        );
      }
    }
  }

  if (errors.length) {
    throw new HttpError(400, errors.join(" "));
  }

  const aiInput = JSON.stringify({
    projectName: draft.projectName.slice(0, 200),
    projectBrief: draft.projectBrief.slice(0, 3000),
    deliverableRequirements: draft.deliverableRequirements.slice(0, 3000),
    requiresXPost: draft.requiresXPost ?? false,
    categories: Object.keys(draft.bountyRates).filter((k) => Number(draft.bountyRates[k as BountyCategory]) > 0),
  });

  let raw: string;
  try {
    raw = await runComplianceAiReview(aiInput);
  } catch (error) {
    throw new HttpError(503, complianceAiUnavailableMessage(error));
  }
  let parsed: { approved?: boolean; reasons?: string[] };
  try {
    parsed = JSON.parse(raw || "{}") as { approved?: boolean; reasons?: string[] };
  } catch {
    console.error("[compliance] AI returned invalid JSON", raw.slice(0, 200));
    throw new HttpError(503, "Campaign compliance review failed. Try again.");
  }
  if (parsed.approved !== true) {
    const reasons =
      Array.isArray(parsed.reasons) && parsed.reasons.length > 0
        ? parsed.reasons.join(" ")
        : "Campaign failed AI compliance review.";
    throw new HttpError(400, reasons);
  }
}