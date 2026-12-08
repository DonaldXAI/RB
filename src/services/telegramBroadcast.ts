import { config } from "../config.js";

export type InlineButton = { text: string; url: string };

type SendOptions = {
  parseMode?: "HTML" | "Markdown";
  buttons?: InlineButton[][];
  disablePreview?: boolean;
};

export function publicRaidhiveOrigin(): string {
  const origin = config.FRONTEND_ORIGIN.replace(/\/$/, "");
  if (/localhost|127\.0\.0\.1|lovable\.app/i.test(origin)) return "https://raidhive.xyz";
  return origin;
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

function solscanTxUrl(signature: string): string {
  const trimmed = signature.trim();
  return `https://solscan.io/tx/${trimmed}`;
}

export { solscanTxUrl };

export async function sendTelegramChannelMessage(text: string, options?: SendOptions): Promise<boolean> {
  const chatId = config.TELEGRAM_CHANNEL_ID;
  if (!chatId) {
    console.warn("[telegram] TELEGRAM_CHANNEL_ID unset; broadcast skipped");
    return false;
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
        row.map((button) => ({ text: button.text, url: button.url })),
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
      return false;
    }
    return true;
  } catch (error) {
    console.error("[telegram] channel send error", error);
    return false;
  }
}