import { config } from "../config.js";
import { dollarTickerLabel } from "./promoTicker.js";
import type { InlineButton } from "../services/telegramBroadcast.js";
import { buyRhiveUrl, publicRaidhiveOrigin, raidCampaignUrl, verifiedCallersUrl } from "../services/telegramBroadcast.js";

export function officialXProfileUrl(): string {
  return `https://x.com/${config.OFFICIAL_X_USERNAME}`;
}

function normalizeUrlHost(url: string): string | null {
  try {
    return new URL(url.trim()).href.replace(/\/$/, "").toLowerCase();
  } catch {
    return null;
  }
}

/** Shared footer — Bounties hub + Callers + token site (no Kickoff / legacy tiles). */
export function raidHiveEcosystemKeyboard(): InlineButton[][] {
  return [
    [
      { text: "🌐 RaidHive", url: publicRaidhiveOrigin(), style: "primary" },
      { text: "📊 Verified Callers", url: verifiedCallersUrl(), style: "primary" },
    ],
    [{ text: "🪙 $RHIVE Token", url: buyRhiveUrl(), style: "primary" }],
  ];
}

/** Bounty channel post: View bounty (primary, left) + $RHIVE Site (secondary); optional founder site row. */
export function bountyCampaignBroadcastKeyboard(input: {
  campaignId: string;
  promoTicker?: string | null;
  projectUrl?: string | null;
  ctaText: string;
  /** Defaults to raid detail page for `campaignId`. */
  ctaUrl?: string;
}): InlineButton[][] {
  const rows: InlineButton[][] = [
    [
      {
        text: input.ctaText,
        url: input.ctaUrl ?? raidCampaignUrl(input.campaignId),
        style: "danger",
      },
      {
        text: "🌐 RaidHive",
        url: publicRaidhiveOrigin(),
        style: "primary",
      },
    ],
  ];

  const site = input.projectUrl?.trim();
  const rhiveToken = normalizeUrlHost(buyRhiveUrl());
  const siteNorm = site ? normalizeUrlHost(site) : null;
  const showProjectSite =
    siteNorm && rhiveToken && siteNorm !== rhiveToken && !siteNorm.startsWith(`${rhiveToken}/`);
  const ticker = dollarTickerLabel(input.promoTicker ?? null);
  if (showProjectSite && site) {
    rows.push([
      {
        text: ticker ? `🌐 ${ticker} site` : "🌐 Project site",
        url: site,
        style: "success",
      },
    ]);
  }

  rows.push(
    [
      { text: "📊 Verified Callers", url: verifiedCallersUrl(), style: "primary" },
      { text: "🪙 $RHIVE Token", url: buyRhiveUrl(), style: "primary" },
    ],
  );

  return rows;
}

export function withEcosystemFooter(primary: InlineButton[][]): InlineButton[][] {
  const ecosystem = raidHiveEcosystemKeyboard();
  if (!primary.length) return ecosystem;
  const ctaRow = primary.length === 1 && primary[0]?.length === 1 ? primary[0] : primary.flat();
  if (ctaRow.length === 1) {
    const btn = ctaRow[0]!;
    return [...ecosystem, [{ ...btn, style: btn.style ?? "danger" }]];
  }
  return [...ecosystem, ...primary.map((row) => row.map((b) => ({ ...b, style: b.style ?? "danger" })))];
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
  if (website) sponsorRow.push({ text: `🌐 ${ticker} Site`, url: website, style: "primary" });
  if (xProfile) sponsorRow.push({ text: `𝕏 ${ticker}`, url: xProfile, style: "primary" });

  if (!sponsorRow.length) return raidHiveEcosystemKeyboard();
  return [sponsorRow, ...raidHiveEcosystemKeyboard()];
}