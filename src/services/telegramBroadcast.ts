import { config } from "../config.js";
import { canonicalPublicOrigin } from "../lib/canonicalOrigin.js";

/** Bot API 9.4+ `style` — blue / green / red tiles (older Telegram clients ignore). */
export type TelegramButtonStyle = "primary" | "success" | "danger";

export type InlineButton = { text: string; url: string; style?: TelegramButtonStyle };

type SendOptions = {
  parseMode?: "HTML" | "Markdown";
  buttons?: InlineButton[][];
  disablePreview?: boolean;
};

export function publicRaidhiveOrigin(): string {
  return canonicalPublicOrigin();
}

export function raidCampaignUrl(campaignId: string): string {
  return `${publicRaidhiveOrigin()}/raids/${campaignId}`;
}

export function launchCampaignUrl(): string {
  return `${publicRaidhiveOrigin()}/founders`;
}

export function buyRhiveUrl(): string {
  return "https://token.raidhive.xyz";
}

export function verifiedCallersUrl(): string {
  return `${publicRaidhiveOrigin()}/callers`;
}

function solscanTxUrl(signature: string): string {
  const trimmed = signature.trim();
  return `https://solscan.io/tx/${trimmed}`;
}

export { solscanTxUrl };

export async function sendTelegramChannelMessage(
  text: string,
  options?: SendOptions,
): Promise<{ ok: boolean; messageId?: number }> {
  const chatId = config.TELEGRAM_CHANNEL_ID;
  if (!chatId) {
    console.warn("[telegram] TELEGRAM_CHANNEL_ID unset; broadcast skipped");
    return { ok: false };
  }

  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: options?.parseMode ?? "HTML",
    disable_web_page_preview: options?.disablePreview ?? true,
  };

  if (options?.buttons?.length) {
    body.reply_markup = {
      inline_keyboard: options.buttons.map((row) =>
        row.map((button) => {
          const entry: Record<string, string> = { text: button.text, url: button.url };
          if (button.style) entry.style = button.style;
          return entry;
        }),
      ),
    };
  }

  try {
    const response = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(`[telegram] channel send failed HTTP ${response.status} ${detail.slice(0, 300)}`);
      return { ok: false };
    }
    const payload = (await response.json().catch(() => null)) as { result?: { message_id?: number } } | null;
    const messageId = payload?.result?.message_id;
    return { ok: true, messageId };
  } catch (error) {
    console.error("[telegram] channel send error", error);
    return { ok: false };
  }
}

export async function pinTelegramChannelMessage(messageId: number): Promise<boolean> {
  const chatId = config.TELEGRAM_CHANNEL_ID;
  if (!chatId) return false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/pinChatMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        disable_notification: true,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(`[telegram] pin failed HTTP ${response.status} ${detail.slice(0, 300)}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[telegram] pin error", error);
    return false;
  }
}