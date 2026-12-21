import { config, HttpError } from "../config.js";
import { ACTIVITY_TWEET_SAMPLE_SIZE } from "../lib/activityPolicy.js";

const OEMBED_ENDPOINT = "https://publish.twitter.com/oembed";
const X_API = "https://api.twitter.com/2";
const MIN_ACCOUNT_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export type XBadgeType = "gold" | "blue" | "grey" | "none";

export type XProfile = {
  id: string;
  username: string;
  followers: number;
  following: number;
  tweetCount: number;
  createdAt: string;
  ageDays: number;
  bio: string;
  profileImage: string | null;
  badgeType: XBadgeType;
};

export type GetUserProfileOptions = {
  requireMinAge?: boolean;
};

export type XOEmbedResult = {
  authorName: string | null;
  html: string | null;
  url: string;
};

type XUserV2 = {
  id?: string;
  username?: string;
  name?: string;
  created_at?: string;
  description?: string;
  profile_image_url?: string;
  verified?: boolean;
  verified_type?: string;
  public_metrics?: {
    followers_count?: number;
    following_count?: number;
    tweet_count?: number;
  };
};

function bearerOrThrow(): string {
  const bearer = config.X_API_BEARER_TOKEN?.trim();
  if (!bearer) {
    throw new HttpError(
      503,
      "Official X API is not configured. Set X_API_BEARER_TOKEN on Render (X Developer Portal app-only bearer).",
    );
  }
  return bearer;
}

async function xApiGet<T>(url: string): Promise<T> {
  const bearer = bearerOrThrow();
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    console.error("[x-official] request failed", error);
    throw new HttpError(503, "X API is temporarily unavailable");
  }
  if (response.status === 429) {
    throw new HttpError(503, "X API rate limit — retry in a few minutes");
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error("[x-official] http", response.status, body.slice(0, 500));
    if (response.status === 404) throw new HttpError(400, "X account was not found");
    if (response.status === 401) {
      throw new HttpError(
        503,
        "X API rejected the bearer token. Regenerate the app-only token in the X Developer Portal and update X_API_BEARER_TOKEN on Render.",
      );
    }
    if (response.status === 403) {
      throw new HttpError(
        503,
        "X API access denied. Enable Users read for this project (X Developer Portal → your app → User authentication or product access) and confirm the bearer token matches that app.",
      );
    }
    if (response.status === 402) {
      throw new HttpError(
        503,
        "X API quota or billing issue (402). Check usage and plan in the X Developer Portal, then retry.",
      );
    }
    if (response.status === 400) {
      throw new HttpError(502, "X profile lookup failed (invalid request to X API — check server logs)");
    }
    throw new HttpError(502, "X profile lookup failed");
  }
  return (await response.json()) as T;
}

export function mapXBadgeType(user: Pick<XUserV2, "verified" | "verified_type">): XBadgeType {
  const verifiedType = String(user.verified_type ?? "")
    .trim()
    .toLowerCase();
  if (verifiedType.includes("business")) return "gold";
  if (verifiedType.includes("government") || verifiedType === "gov") return "grey";
  if (user.verified === true) return "blue";
  return "none";
}

export function normalizeHandle(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

async function fetchUserByUsername(handle: string, userFields: string): Promise<XUserV2 | null> {
  const url = new URL(`${X_API}/users/by/username/${encodeURIComponent(handle)}`);
  url.searchParams.set("user.fields", userFields);
  try {
    const body = await xApiGet<{ data?: XUserV2 }>(url.toString());
    return body.data ?? null;
  } catch (error) {
    if (
      error instanceof HttpError &&
      error.status === 502 &&
      userFields.includes("verified_type")
    ) {
      console.warn("[x-official] retrying user lookup with reduced user.fields");
      const fallback = new URL(`${X_API}/users/by/username/${encodeURIComponent(handle)}`);
      fallback.searchParams.set("user.fields", "created_at,description,profile_image_url,public_metrics,verified");
      const body = await xApiGet<{ data?: XUserV2 }>(fallback.toString());
      return body.data ?? null;
    }
    throw error;
  }
}

export async function getUserProfile(
  username: string,
  options: GetUserProfileOptions = {},
): Promise<XProfile> {
  const requireMinAge = options.requireMinAge !== false;
  const handle = normalizeHandle(username);
  if (!handle || handle.length > 15) throw new HttpError(400, "Set a valid X username before an eligibility check");

  const data = await fetchUserByUsername(
    handle,
    "created_at,description,profile_image_url,public_metrics,verified,verified_type",
  );
  if (!data?.id || !data.username) throw new HttpError(400, "X account was not found or is unavailable");

  const createdAtRaw = data.created_at ?? "";
  const createdAtMs = Date.parse(createdAtRaw);
  let createdAtIso = new Date(0).toISOString();
  let ageDays = 0;
  if (Number.isFinite(createdAtMs)) {
    const ageMs = Date.now() - createdAtMs;
    if (requireMinAge && ageMs < MIN_ACCOUNT_AGE_MS) {
      throw new HttpError(400, "X account must be at least 90 days old");
    }
    createdAtIso = new Date(createdAtMs).toISOString();
    ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
  }

  const metrics = data.public_metrics ?? {};
  return {
    id: data.id,
    username: data.username,
    followers: Number(metrics.followers_count ?? 0),
    following: Number(metrics.following_count ?? 0),
    tweetCount: Number(metrics.tweet_count ?? 0),
    createdAt: createdAtIso,
    ageDays,
    bio: String(data.description ?? ""),
    profileImage: data.profile_image_url ?? null,
    badgeType: mapXBadgeType(data),
  };
}

/** Recent public posts via official X API v2 (eligibility activity sample). */
export async function getRecentUserTweets(
  profile: Pick<XProfile, "id" | "username">,
  maxTweets = ACTIVITY_TWEET_SAMPLE_SIZE,
): Promise<string[]> {
  const texts: string[] = [];
  let paginationToken: string | undefined;

  while (texts.length < maxTweets) {
    const url = new URL(`${X_API}/users/${profile.id}/tweets`);
    url.searchParams.set("max_results", String(Math.min(100, maxTweets - texts.length)));
    url.searchParams.set("tweet.fields", "text");
    url.searchParams.set("exclude", "retweets");
    if (paginationToken) url.searchParams.set("pagination_token", paginationToken);

    const body = await xApiGet<{
      data?: { text?: string }[];
      meta?: { next_token?: string };
    }>(url.toString());

    for (const row of body.data ?? []) {
      const text = String(row.text ?? "").trim();
      if (text) texts.push(text.slice(0, 280));
      if (texts.length >= maxTweets) break;
    }

    paginationToken = body.meta?.next_token;
    if (!paginationToken || !body.data?.length) break;
  }

  return texts;
}

export function isXStatusUrl(url: string): boolean {
  return /^https:\/\/(x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i.test(url.trim());
}

export function normalizeXStatusUrl(url: string): string {
  const trimmed = url.trim();
  if (!isXStatusUrl(trimmed)) {
    throw new HttpError(400, "Proof must be a public X status URL when an X post is submitted.");
  }
  return trimmed.split("?")[0] ?? trimmed;
}

export async function fetchXOEmbed(statusUrl: string): Promise<XOEmbedResult> {
  const url = normalizeXStatusUrl(statusUrl);
  const endpoint = new URL(OEMBED_ENDPOINT);
  endpoint.searchParams.set("url", url);
  endpoint.searchParams.set("omit_script", "1");
  endpoint.searchParams.set("dnt", "1");

  const response = await fetch(endpoint.toString(), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new HttpError(400, "X post URL could not be verified via oEmbed. Check that the post is public.");
  }
  const body = (await response.json()) as { author_name?: string; html?: string };
  return { authorName: body.author_name ?? null, html: body.html ?? null, url };
}

export async function fetchTweetTextOfficial(statusUrl: string): Promise<string | null> {
  const match = statusUrl.match(/status\/(\d+)/i);
  if (!match) return null;
  const tweetId = match[1];
  try {
    const apiUrl = new URL(`${X_API}/tweets/${tweetId}`);
    apiUrl.searchParams.set("tweet.fields", "text,author_id");
    const body = await xApiGet<{ data?: { text?: string } }>(apiUrl.toString());
    return body.data?.text?.trim() ?? null;
  } catch {
    return null;
  }
}

/** Official tweet author id. Returns null when the post cannot be bound to a numeric X user. */
export async function fetchTweetAuthorIdOfficial(statusUrl: string): Promise<string | null> {
  const match = statusUrl.match(/status\/(\d+)/i);
  if (!match) return null;
  const apiUrl = new URL(`${X_API}/tweets/${match[1]}`);
  apiUrl.searchParams.set("tweet.fields", "author_id");
  const body = await xApiGet<{ data?: { author_id?: string } }>(apiUrl.toString());
  const authorId = body.data?.author_id?.trim();
  return authorId ? authorId : null;
}

export async function voluntaryXPostProof(
  statusUrl: string,
  creatorUsername: string,
): Promise<{ url: string; textForGrading: string; authorName: string | null }> {
  const oembed = await fetchXOEmbed(statusUrl);
  const officialText = await fetchTweetTextOfficial(statusUrl);
  const handle = normalizeHandle(creatorUsername);
  if (oembed.authorName && !oembed.authorName.toLowerCase().includes(handle)) {
    throw new HttpError(400, "X post must be authored by your linked X handle (voluntary original post only).");
  }
  const textForGrading =
    officialText ??
    oembed.html?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 4_000) ??
    "";
  if (!textForGrading) {
    throw new HttpError(400, "Could not read post content for grading. Paste a summary in deliverableText.");
  }
  return { url: oembed.url, textForGrading, authorName: oembed.authorName };
}