import { asUsdc, supabase, throwDb } from "../config.js";
import {
  BOUNTY_CATEGORIES,
  BOUNTY_CATEGORY_LABELS,
  type BountyCategory,
} from "../lib/bountyCategories.js";
import { dollarTickerLabel } from "../lib/promoTicker.js";
import { bountyCampaignBroadcastKeyboard } from "../lib/telegramKeyboards.js";
import { launchCampaignUrl, publicRaidhiveOrigin, sendTelegramChannelMessage } from "./telegramBroadcast.js";

type CampaignRow = {
  id: string;
  project_name: string | null;
  project_handle: string | null;
  promo_ticker?: string | null;
  project_url?: string | null;
  base_rates?: Record<string, number> | null;
  total_budget_usdc: number | string;
  remaining_budget_usdc: number | string;
  status: string;
};

const SUBMIT_WORK_PHRASE: Record<BountyCategory, string> = {
  meme_pack: "memes or stickers",
  lore_alpha: "lore or alpha content",
  short_video: "short videos",
  beta_test: "beta testnet feedback",
  custom_task: "custom deliverables",
};

function fundedBountyCategories(baseRates: Record<string, number> | null | undefined): BountyCategory[] {
  const rates = baseRates ?? {};
  return BOUNTY_CATEGORIES.filter((cat) => Number(rates[cat] ?? 0) > 0);
}

function titleCaseWords(value: string): string {
  return value.replace(/\b\w+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
}

function fundedWorkTypeTitle(categories: BountyCategory[]): string {
  if (!categories.length) return "Creator bounty";
  return categories.map((cat) => titleCaseWords(BOUNTY_CATEGORY_LABELS[cat])).join(" · ");
}

function fundedCampaignLine(camp: CampaignBroadcastMeta, categories: BountyCategory[]): string {
  const project = campaignTitle(camp);
  const work = fundedWorkTypeTitle(categories);
  const ticker = dollarTickerLabel(camp.promo_ticker);
  const prefix = ticker ? `${ticker} ${work}` : work;
  return `${prefix} · ${project}`;
}

function fundedSubmitPhrase(categories: BountyCategory[], promoTicker: string | null | undefined): string {
  const list =
    categories.length > 0
      ? categories.map((cat) => SUBMIT_WORK_PHRASE[cat])
      : ["creator deliverables"];
  const work =
    list.length === 1
      ? list[0]!
      : `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
  const ticker = dollarTickerLabel(promoTicker);
  if (ticker) return `original ${ticker} ${work}`;
  return `original ${work}`;
}

type BroadcastColumn =
  | "tg_funded_broadcast_at"
  | "tg_low_budget_broadcast_at"
  | "tg_completed_broadcast_at";

async function claimCampaignBroadcast(campaignId: string, column: BroadcastColumn): Promise<boolean> {
  const now = new Date().toISOString();
  const updated = await supabase
    .from("campaigns")
    .update({ [column]: now })
    .eq("id", campaignId)
    .is(column, null)
    .select("id")
    .maybeSingle();
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes(column) && msg.includes("does not exist")) {
      console.warn(`[broadcast] run sql/campaign_telegram_broadcasts.sql — missing ${column}`);
      return false;
    }
    throwDb(updated.error, "claim campaign broadcast");
  }
  return Boolean(updated.data);
}

function campaignTitle(row: { project_name?: string | null; project_handle?: string | null }): string {
  return (row.project_name ?? row.project_handle ?? "RaidHive campaign").trim();
}

type CampaignBroadcastMeta = Pick<
  CampaignRow,
  "project_name" | "project_handle" | "promo_ticker" | "project_url"
>;

function broadcastTitleHtml(row: CampaignBroadcastMeta): string {
  const name = escapeHtml(campaignTitle(row));
  const ticker = dollarTickerLabel(row.promo_ticker);
  if (ticker) return `<b>${escapeHtml(ticker)}</b> · <b>${name}</b>`;
  return `<b>${name}</b>`;
}

function bountyCtaLabel(_row: CampaignBroadcastMeta, verb: string): string {
  return `${verb} →`;
}

function projectLinkLine(projectUrl: string | null | undefined): string {
  const url = projectUrl?.trim();
  if (!url) return "";
  return `🌐 ${escapeHtml(url)}`;
}

function usd(amount: number): string {
  return amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function loadActiveCampaignForFundedBroadcast(campaignId: string): Promise<CampaignRow | null> {
  const row = await supabase
    .from("campaigns")
    .select(
      "id, project_name, project_handle, promo_ticker, project_url, base_rates, total_budget_usdc, status",
    )
    .eq("id", campaignId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load campaign for funded broadcast");
  if (!row.data || row.data.status !== "active") return null;
  return row.data as CampaignRow;
}

/** Send current funded-bounty template to Telegram (no dedupe). */
export async function sendCampaignFundedBroadcastNow(
  campaignId: string,
): Promise<{ ok: boolean; campaignId: string; telegramOk: boolean }> {
  const camp = await loadActiveCampaignForFundedBroadcast(campaignId);
  if (!camp) {
    return { ok: false, campaignId, telegramOk: false };
  }

  const budget = asUsdc(camp.total_budget_usdc);
  const categories = fundedBountyCategories(camp.base_rates ?? null);
  const campaignLine = fundedCampaignLine(camp, categories);
  const submitPhrase = fundedSubmitPhrase(categories, camp.promo_ticker);
  const platformUrl = publicRaidhiveOrigin();

  const text = [
    "Bounty funded ✅",
    "",
    `Campaign: ${campaignLine}`,
    `Budget: $${usd(budget)} USDC (escrow)`,
    `Platform: ${platformUrl}`,
    "",
    `Create & submit ${submitPhrase} per the campaign rubric to earn USDC. ($RHIVE utility covers RaidHive Bounties + Verified Caller Analytics; bounty payouts are 100% USDC.)`,
  ].join("\n");

  const result = await sendTelegramChannelMessage(text, {
    buttons: bountyCampaignBroadcastKeyboard({
      campaignId,
      promoTicker: camp.promo_ticker,
      projectUrl: camp.project_url,
      ctaText: "View bounty",
    }),
  });

  return { ok: true, campaignId, telegramOk: result.ok };
}

/** 1 — New raid funded (escrow confirmed). */
export async function broadcastCampaignFunded(campaignId: string): Promise<void> {
  const claimed = await claimCampaignBroadcast(campaignId, "tg_funded_broadcast_at");
  if (!claimed) return;
  await sendCampaignFundedBroadcastNow(campaignId);
}

/** Admin / ops: re-post funded template for an active campaign. */
export async function resendCampaignFundedBroadcast(campaignId: string): Promise<{
  ok: boolean;
  campaignId: string;
  telegramOk: boolean;
  message: string;
}> {
  const camp = await loadActiveCampaignForFundedBroadcast(campaignId);
  if (!camp) {
    return {
      ok: false,
      campaignId,
      telegramOk: false,
      message: "Campaign not found or not active",
    };
  }
  const sent = await sendCampaignFundedBroadcastNow(campaignId);
  return {
    ...sent,
    message: sent.telegramOk
      ? "Funded bounty broadcast sent to Telegram channel"
      : "Telegram send failed — check TELEGRAM_BOT_TOKEN and channel admin",
  };
}

/** 2 — Pool ≤20% budget remaining (~80% filled). */
export async function maybeBroadcastCampaignLowBudget(campaignId: string): Promise<void> {
  const row = await supabase
    .from("campaigns")
    .select(
      "id, project_name, project_handle, promo_ticker, project_url, total_budget_usdc, remaining_budget_usdc, status, tg_low_budget_broadcast_at",
    )
    .eq("id", campaignId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load campaign for low budget broadcast");
  if (!row.data || row.data.status !== "active") return;
  if (row.data.tg_low_budget_broadcast_at) return;

  const total = asUsdc(row.data.total_budget_usdc);
  const remaining = asUsdc(row.data.remaining_budget_usdc);
  if (total <= 0) return;

  const remainingPct = (remaining / total) * 100;
  if (remainingPct > 20) return;

  const claimed = await claimCampaignBroadcast(campaignId, "tg_low_budget_broadcast_at");
  if (!claimed) return;

  const camp = row.data as CampaignRow;
  const usedPct = 100 - remainingPct;

  const text = [
    "<b>80% of Bounty Slots Claimed</b>",
    "",
    `${broadcastTitleHtml(camp)} is <b>${usedPct.toFixed(0)}% funded</b> — only <b>$${usd(remaining)} USDC</b> left.`,
    "",
    "Last chance to submit original work before this bounty closes.",
    projectLinkLine(camp.project_url),
  ]
    .filter(Boolean)
    .join("\n");

  await sendTelegramChannelMessage(text, {
    buttons: bountyCampaignBroadcastKeyboard({
      campaignId,
      promoTicker: camp.promo_ticker,
      projectUrl: camp.project_url,
      ctaText: `⚡ ${bountyCtaLabel(camp, "Submit work")}`,
    }),
  });
}

async function completionEarnings(campaignId: string): Promise<{
  totalPaidUsdc: number;
  raiderCount: number;
  rhiveHolderPaidUsdc: number;
  rhiveHolderCount: number;
}> {
  const subs = await supabase
    .from("submissions")
    .select("raider_id, earned_usdc")
    .eq("campaign_id", campaignId)
    .eq("status", "verified");
  if (subs.error) throwDb(subs.error, "load submissions for completion broadcast");

  const rows = subs.data ?? [];
  const byRaider = new Map<string, number>();
  for (const sub of rows) {
    const id = sub.raider_id as string;
    byRaider.set(id, (byRaider.get(id) ?? 0) + asUsdc(sub.earned_usdc));
  }

  const raiderIds = [...byRaider.keys()];
  let rhiveHolderPaidUsdc = 0;
  let rhiveHolderCount = 0;
  if (raiderIds.length) {
    const profiles = await supabase
      .from("profiles")
      .select("id, rhive_perks_opt_in, rhive_tier")
      .in("id", raiderIds);
    if (profiles.error) throwDb(profiles.error, "load rhive profiles for completion broadcast");
    const rhiveIds = new Set<string>();
    for (const prof of profiles.data ?? []) {
      if (prof.rhive_perks_opt_in === true && prof.rhive_tier && prof.rhive_tier !== "starter") {
        rhiveIds.add(prof.id as string);
      }
    }
    for (const id of rhiveIds) {
      rhiveHolderCount += 1;
      rhiveHolderPaidUsdc += byRaider.get(id) ?? 0;
    }
  }

  const totalPaidUsdc = [...byRaider.values()].reduce((sum, n) => sum + n, 0);
  return { totalPaidUsdc, raiderCount: byRaider.size, rhiveHolderPaidUsdc, rhiveHolderCount };
}

/** 3 — Campaign completed (pool budget exhausted). */
export async function maybeBroadcastCampaignCompleted(campaignId: string): Promise<void> {
  const row = await supabase
    .from("campaigns")
    .select("id, project_name, project_handle, promo_ticker, project_url, status, tg_completed_broadcast_at")
    .eq("id", campaignId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load campaign for completed broadcast");
  if (!row.data || row.data.status !== "completed") return;
  if (row.data.tg_completed_broadcast_at) return;

  const claimed = await claimCampaignBroadcast(campaignId, "tg_completed_broadcast_at");
  if (!claimed) return;

  const camp = row.data as CampaignBroadcastMeta;
  const stats = await completionEarnings(campaignId);

  const lines = [
    "<b>Bounty Completed &amp; Paid Out</b>",
    "",
    `${broadcastTitleHtml(camp)} has finished.`,
    "",
    `<b>$${usd(stats.totalPaidUsdc)} USDC</b> earned across <b>${stats.raiderCount}</b> raider${stats.raiderCount === 1 ? "" : "s"}.`,
  ];

  if (stats.rhiveHolderCount > 0) {
    lines.push(
      "",
      `<b>$RHIVE</b> holders (perks enabled): <b>$${usd(stats.rhiveHolderPaidUsdc)} USDC</b> in boosted payouts across ${stats.rhiveHolderCount} raider${stats.rhiveHolderCount === 1 ? "" : "s"}.`,
    );
  }

    lines.push("", "Social proof: real USDC creator bounties on RaidHive.");

  const completedLink = projectLinkLine(camp.project_url);
  if (completedLink) lines.splice(3, 0, completedLink);

  await sendTelegramChannelMessage(lines.join("\n"), {
    buttons: bountyCampaignBroadcastKeyboard({
      campaignId,
      promoTicker: camp.promo_ticker,
      projectUrl: camp.project_url,
      ctaText: "🚀 Launch a pool →",
      ctaUrl: launchCampaignUrl(),
    }),
  });
}

export async function afterCampaignActivated(campaignId: string): Promise<void> {
  try {
    await broadcastCampaignFunded(campaignId);
  } catch (error) {
    console.error("[broadcast] funded", error);
  }
}

export async function afterVerifiedRaid(campaignId: string): Promise<void> {
  try {
    const row = await supabase.from("campaigns").select("status").eq("id", campaignId).maybeSingle();
    if (row.error) throwDb(row.error, "load campaign status after raid");
    await maybeBroadcastCampaignLowBudget(campaignId);
    if (row.data?.status === "completed") {
      await maybeBroadcastCampaignCompleted(campaignId);
    }
  } catch (error) {
    console.error("[broadcast] after raid", error);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}