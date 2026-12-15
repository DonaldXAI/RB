import { config } from "../config.js";
import {
  categoryCallbackData,
  SUPPORT_CATEGORIES,
} from "../lib/telegramSupportCategories.js";

type TelegramApiResult<T> = { ok: true; result: T } | { ok: false; description?: string };

async function telegramApi<T>(method: string, body: Record<string, unknown>): Promise<TelegramApiResult<T>> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const payload = (await response.json().catch(() => null)) as TelegramApiResult<T> | null;
    if (!payload) return { ok: false, description: "Invalid Telegram API response" };
    return payload;
  } catch (error) {
    console.error(`[telegram] ${method} failed`, error);
    return { ok: false, description: "Network error" };
  }
}

export async function sendTelegramChatMessage(
  chatId: number | string,
  text: string,
  options?: {
    parseMode?: "HTML" | "Markdown";
    replyMarkup?: Record<string, unknown>;
    disablePreview?: boolean;
  },
): Promise<boolean> {
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: options?.parseMode ?? "HTML",
    disable_web_page_preview: options?.disablePreview ?? true,
  };
  if (options?.replyMarkup) body.reply_markup = options.replyMarkup;
  const result = await telegramApi<{ message_id: number }>("sendMessage", body);
  return result.ok;
}

export async function answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
  await telegramApi<true>("answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    text: text?.slice(0, 200),
    show_alert: Boolean(text && text.length > 60),
  });
}

export function supportCategoryKeyboard(): Record<string, unknown> {
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < SUPPORT_CATEGORIES.length; i += 2) {
    const row: { text: string; callback_data: string }[] = [
      {
        text: SUPPORT_CATEGORIES[i].label,
        callback_data: categoryCallbackData(SUPPORT_CATEGORIES[i].id),
      },
    ];
    if (SUPPORT_CATEGORIES[i + 1]) {
      row.push({
        text: SUPPORT_CATEGORIES[i + 1].label,
        callback_data: categoryCallbackData(SUPPORT_CATEGORIES[i + 1].id),
      });
    }
    rows.push(row);
  }
  return { inline_keyboard: rows };
}