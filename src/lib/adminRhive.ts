import { asUsdc } from "../config.js";
import { solscanTxUrl } from "../services/telegramBroadcast.js";

export type BuybackReceiptRow = {
  id: string;
  period_start: string;
  period_end: string;
  raidhive_revenue_usdc: unknown;
  rhive_bought_back: unknown;
  rhive_burned: unknown;
  burn_tx_signature: string;
  telegram_sent_at?: string | null;
  created_at?: string;
};

export const ADMIN_BUYBACK_RECEIPT_LIST_COLUMNS =
  "id, period_start, period_end, raidhive_revenue_usdc, rhive_bought_back, rhive_burned, burn_tx_signature, telegram_sent_at, created_at";

export function mapAdminBuybackReceipt(row: BuybackReceiptRow) {
  const burnTxSignature = row.burn_tx_signature?.trim() ?? "";
  return {
    receiptId: row.id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    raidhiveRevenueUsdc: asUsdc(row.raidhive_revenue_usdc),
    rhiveBoughtBack: Number(row.rhive_bought_back ?? 0),
    rhiveBurned: Number(row.rhive_burned ?? 0),
    burnTxSignature,
    burnTxUrl: burnTxSignature ? solscanTxUrl(burnTxSignature) : null,
    telegramSentAt: row.telegram_sent_at ?? null,
    telegramPending: !row.telegram_sent_at,
    createdAt: row.created_at ?? null,
  };
}