import { config } from "../config.js";
import type { InlineButton } from "../services/telegramBroadcast.js";
import {
  buyRhiveUrl,
  publicRaidhiveOrigin,
} from "../services/telegramBroadcast.js";

const KICKOFFIQ_URL = "https://kickoffiq.com";

export function officialXProfileUrl(): string {
  return `https://x.com/${config.OFFICIAL_X_USERNAME}`;
}

/** Standard 2×2 footer on RaidHive channel posts (like buy-bot layouts). */
export function raidHiveEcosystemKeyboard(): InlineButton[][] {
  return [
    [
      { text: "🪙 $RHIVE", url: buyRhiveUrl() },
      { text: "🐝 USDC Bounties", url: publicRaidhiveOrigin() },
    ],
    [
      { text: "⚽ KickoffIQ", url: KICKOFFIQ_URL },
      { text: `𝕏 @${config.OFFICIAL_X_USERNAME}`, url: officialXProfileUrl() },
    ],
  ];
}

export function withEcosystemFooter(primary: InlineButton[][]): InlineButton[][] {
  if (!primary.length) return raidHiveEcosystemKeyboard();
  return [...primary, ...raidHiveEcosystemKeyboard()];
}

const X_HOST = /^(x\.com|twitter\.com|www\.x\.com|www\.twitter\.com)$/i;

function isXUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return X_HOST.test(host) || host.endsWith(".x.com");
  } catch {
    return false;
  }
}

/** Pull $TICKER from headline or build a short label from the project name. */
export function promoTickerFromHeadline(headline: string): string {
  const raw = headline.trim();
  const explicit = raw.match(/\$([A-Za-z0-9]{2,12})/);
  if (explicit) return `$${explicit[1]!.toUpperCase()}`;

  const cleaned = raw.replace(/[^\w\s]/g, " ").trim().split(/\s+/)[0] ?? "Project";
  const token = cleaned.slice(0, 10).toUpperCase();
  return token ? `$${token}` : "$PROJECT";
}

function xUrlFromHeadline(headline: string): string | null {
  const mention = headline.match(/@([A-Za-z0-9_]{1,15})/);
  if (mention) return `https://x.com/${mention[1]}`;
  return null;
}

/** Founder / ad spotlight: sponsor row + ecosystem footer. */
export function sponsorAdKeyboard(input: {
  headline: string;
  websiteUrl?: string | null;
  xUrl?: string | null;
}): InlineButton[][] {
  const ticker = promoTickerFromHeadline(input.headline);
  const rawWeb = input.websiteUrl?.trim() ?? "";
  const rawX = input.xUrl?.trim() ?? "";

  const website = rawWeb && !isXUrl(rawWeb) ? rawWeb : null;
  let xProfile: string | null = null;
  if (rawX && isXUrl(rawX)) xProfile = rawX;
  else if (rawWeb && isXUrl(rawWeb)) xProfile = rawWeb;
  else xProfile = xUrlFromHeadline(input.headline);

  const sponsorRow: InlineButton[] = [];
  if (website) sponsorRow.push({ text: `🌐 ${ticker} Site`, url: website });
  if (xProfile) sponsorRow.push({ text: `𝕏 ${ticker}`, url: xProfile });

  const primary: InlineButton[][] = sponsorRow.length ? [sponsorRow] : [];
  return withEcosystemFooter(primary);
}