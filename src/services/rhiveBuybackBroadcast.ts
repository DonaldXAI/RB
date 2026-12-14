import { asUsdc, supabase, throwDb } from "../config.js";
import { withEcosystemFooter } from "../lib/telegramKeyboards.js";
import { sendTelegramChannelMessage, solscanTxUrl } from "./telegramBroadcast.js";

export type BuybackReceiptInput = {
  periodStart: string;
  periodEnd: string;
  raidhiveRevenueUsdc: number;
  rhiveBoughtBack: number;
  rhiveBurned: number;
  burnTxSignature: string;
};

function formatTokens(amount: number): string {
  if (amount >= 1_000_000) return `${(amount / 1_000_000).toFixed(2)}M`;
  if (amount >= 1_000) return `${(amount / 1_000).toFixed(2)}K`;
  return amount.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

export async function createBuybackReceipt(input: BuybackReceiptInput): Promise<string> {
  const inserted = await supabase
    .from("rhive_buyback_receipts")
    .insert({
      period_start: input.periodStart,
      period_end: input.periodEnd,
      raidhive_revenue_usdc: asUsdc(input.raidhiveRevenueUsdc),
      rhive_bought_back: input.rhiveBoughtBack,
      rhive_burned: input.rhiveBurned,
      burn_tx_signature: input.burnTxSignature.trim(),
    })
    .select("id")
    .single();
  if (inserted.error) {
    const msg = inserted.error.message.toLowerCase();
    if (msg.includes("rhive_buyback_receipts") && msg.includes("does not exist")) {
      throw new Error("Run sql/rhive_buyback_receipts.sql in Supabase");
    }
    throwDb(inserted.error, "insert buyback receipt");
  }
  return inserted.data.id as string;
}

export async function broadcastBuybackReceipt(receiptId: string): Promise<boolean> {
  const row = await supabase.from("rhive_buyback_receipts").select("*").eq("id", receiptId).maybeSingle();
  if (row.error) throwDb(row.error, "load buyback receipt");
  if (!row.data) return false;
  if (row.data.telegram_sent_at) return true;

  const revenue = asUsdc(row.data.raidhive_revenue_usdc);
  const bought = Number(row.data.rhive_bought_back);
  const burned = Number(row.data.rhive_burned);
  const tx = row.data.burn_tx_signature as string;
  const periodEnd = new Date(row.data.period_end as string).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

  const text = [
    "<b>Weekly $RHIVE Buyback &amp; Burn</b>",
    "",
    `Week ending <b>${periodEnd}</b>`,
    "",
    `RaidHive platform revenue (week): <b>$${revenue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC</b>`,
    `$RHIVE bought back: <b>${formatTokens(bought)} $RHIVE</b>`,
    `Permanently burned: <b>${formatTokens(burned)} $RHIVE</b>`,
    "",
    "Verify the burn on-chain below.",
  ].join("\n");

  const sent = await sendTelegramChannelMessage(text, {
    buttons: withEcosystemFooter([
      [{ text: "🔥 Verify burn on Solscan", url: solscanTxUrl(tx), style: "danger" }],
    ]),
  });

  if (sent.ok) {
    await supabase
      .from("rhive_buyback_receipts")
      .update({ telegram_sent_at: new Date().toISOString() })
      .eq("id", receiptId)
      .is("telegram_sent_at", null);
  }
  return sent.ok;
}

/** Sunday job: broadcast the oldest receipt not yet sent to Telegram. */
export async function broadcastPendingBuybackReceipts(): Promise<number> {
  const pending = await supabase
    .from("rhive_buyback_receipts")
    .select("id")
    .is("telegram_sent_at", null)
    .order("period_end", { ascending: true })
    .limit(3);
  if (pending.error) {
    const msg = pending.error.message.toLowerCase();
    if (msg.includes("rhive_buyback_receipts") && msg.includes("does not exist")) {
      console.warn("[broadcast] rhive_buyback_receipts table missing — run sql/rhive_buyback_receipts.sql");
      return 0;
    }
    throwDb(pending.error, "list pending buyback receipts");
  }

  let sent = 0;
  for (const item of pending.data ?? []) {
    if (await broadcastBuybackReceipt(item.id as string)) sent += 1;
  }
  return sent;
}

export type RaidhiveRevenueBreakdown = {
  raidhiveRevenueUsdc: number;
  campaignFeesUsdc: number;
  adBannerRevenueUsdc: number;
};

/** Roll up RaidHive USDC revenue for admin preview (platform fees + ad bookings in range). */
export async function raidhiveRevenueBreakdown(
  periodStart: string,
  periodEnd: string,
): Promise<RaidhiveRevenueBreakdown> {
  const [campaigns, ads] = await Promise.all([
    supabase
      .from("campaigns")
      .select("platform_fee_usdc, boost_fee_usdc, created_at")
      .gte("created_at", periodStart)
      .lt("created_at", periodEnd)
      .neq("status", "awaiting_deposit"),
    supabase
      .from("ad_banner_bookings")
      .select("price_usdc, created_at")
      .gte("created_at", periodStart)
      .lt("created_at", periodEnd)
      .in("status", ["active", "queued", "completed"]),
  ]);
  if (campaigns.error) throwDb(campaigns.error, "sum campaign revenue");
  if (ads.error) throwDb(ads.error, "sum ad revenue");

  let campaignFeesUsdc = 0;
  for (const row of campaigns.data ?? []) {
    campaignFeesUsdc += asUsdc(row.platform_fee_usdc) + asUsdc(row.boost_fee_usdc ?? 0);
  }
  let adBannerRevenueUsdc = 0;
  for (const row of ads.data ?? []) {
    adBannerRevenueUsdc += asUsdc(row.price_usdc ?? 0);
  }
  campaignFeesUsdc = asUsdc(campaignFeesUsdc);
  adBannerRevenueUsdc = asUsdc(adBannerRevenueUsdc);
  return {
    campaignFeesUsdc,
    adBannerRevenueUsdc,
    raidhiveRevenueUsdc: asUsdc(campaignFeesUsdc + adBannerRevenueUsdc),
  };
}

export async function sumRaidhiveRevenueUsdc(periodStart: string, periodEnd: string): Promise<number> {
  const breakdown = await raidhiveRevenueBreakdown(periodStart, periodEnd);
  return breakdown.raidhiveRevenueUsdc;
}

export function mapPublicBuybackReceipt(row: Record<string, unknown>) {
  const tx = String(row.burn_tx_signature ?? "");
  return {
    receiptId: row.id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    raidhiveRevenueUsdc: asUsdc(row.raidhive_revenue_usdc),
    rhiveBoughtBack: Number(row.rhive_bought_back ?? 0),
    rhiveBurned: Number(row.rhive_burned ?? 0),
    burnTxSignature: tx,
    burnTxUrl: tx ? `https://solscan.io/tx/${tx}` : null,
    telegramSentAt: row.telegram_sent_at ?? null,
    createdAt: row.created_at,
  };
}

export async function listPublicBuybackReceipts(limit: number) {
  const rows = await supabase
    .from("rhive_buyback_receipts")
    .select("*")
    .order("period_end", { ascending: false })
    .limit(limit);
  if (rows.error) {
    const msg = rows.error.message.toLowerCase();
    if (msg.includes("rhive_buyback_receipts") && msg.includes("does not exist")) {
      return [];
    }
    throwDb(rows.error, "list public buyback receipts");
  }
  return (rows.data ?? []).map((row) => mapPublicBuybackReceipt(row as Record<string, unknown>));
}

export async function loadBuybackReceiptById(receiptId: string) {
  const row = await supabase
    .from("rhive_buyback_receipts")
    .select("*")
    .eq("id", receiptId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load buyback receipt");
  return row.data;
}