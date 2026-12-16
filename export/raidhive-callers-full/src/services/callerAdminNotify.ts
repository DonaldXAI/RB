import { config } from "../config.js";
import { sendTelegramChatMessage } from "./telegramBotApi.js";

export async function notifyCallerAdmin(text: string): Promise<void> {
  const chat = config.ADMIN_TELEGRAM_CHAT_ID?.trim();
  if (!chat) {
    console.warn("[callers]", text);
    return;
  }
  await sendTelegramChatMessage(chat, text);
}