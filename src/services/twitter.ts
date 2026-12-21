/**
 * X integration — official API v2 + publish.twitter.com oEmbed only.
 * No third-party scrapers or engagement automation.
 */
import type { RaidAction } from "../config.js";
import { HttpError } from "../config.js";

export type {
  GetUserProfileOptions,
  XBadgeType,
  XOEmbedResult,
  XProfile,
} from "./xOfficial.js";

export {
  fetchTweetAuthorIdOfficial,
  fetchTweetTextOfficial,
  fetchXOEmbed,
  getRecentUserTweets,
  getUserProfile,
  isXStatusUrl,
  mapXBadgeType,
  normalizeHandle,
  normalizeXStatusUrl,
  voluntaryXPostProof,
} from "./xOfficial.js";

export type RaidVerification = { tweetText: string };

/** @deprecated Engagement raids removed. */
export async function verifyRaidAction(_input: {
  actionType: RaidAction;
  tweetUrl: string;
  targetTweetId: string;
  targetUsername: string;
  raiderUsername: string;
  campaignCreatedAt: string;
}): Promise<RaidVerification> {
  throw new HttpError(410, "Engagement verification is disabled. Use POST /api/bounties/submit.");
}

export function tweetIdFromUrl(value: string): string {
  const match = value.trim().match(/status(?:es)?\/(\d+)/i);
  if (match) return match[1];
  if (/^\d{8,}$/.test(value.trim())) return value.trim();
  throw new HttpError(400, "Invalid request");
}

export function assertProofTweetUrl(tweetUrl: string, raiderUsername: string, tweetId: string): void {
  const handle = raiderUsername.trim().replace(/^@/, "").toLowerCase();
  const pattern = new RegExp(
    `^https://(x\\.com|twitter\\.com)/${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/status/${tweetId}(?:\\?.*)?$`,
    "i",
  );
  const normalized = tweetUrl.trim().replace(/\/$/, "");
  if (!pattern.test(normalized)) {
    throw new HttpError(400, "Proof URL must match your X account and tweet id");
  }
}