import { config, supabase, throwDb } from "../config.js";
import {
  parseCategoryCallbackData,
  supportCategoryById,
  type SupportCategoryId,
} from "../lib/telegramSupportCategories.js";
import {
  answerCallbackQuery,
  sendTelegramChatMessage,
  supportCategoryKeyboard,
} from "./telegramBotApi.js";

const MAX_BODY_LEN = 4000;
const MIN_BODY_LEN = 8;

type TelegramUser = {
  id: number;
  username?: string;
  first_name?: string;
};

type TelegramUpdate = {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    text?: string;
    from?: TelegramUser;
  };
  callback_query?: {
    id: string;
    from: TelegramUser;
    data?: string;
    message?: { chat: { id: number } };
  };
};

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function welcomeText(): string {
  return [
    "<b>RaidHive Support</b>",
    "",
    "Pick a topic below. We’ll ask for one message with details.",
    "",
    "Announcements live in our Telegram channel — this bot is for <b>private support</b> only.",
    "",
    "Never share seed phrases or private keys.",
  ].join("\n");
}

async function upsertSession(chatId: string, category: SupportCategoryId | null): Promise<void> {
  const row = await supabase.from("telegram_support_sessions").upsert(
    {
      telegram_chat_id: chatId,
      pending_category: category,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "telegram_chat_id" },
  );
  if (row.error) {
    const msg = row.error.message.toLowerCase();
    if (msg.includes("telegram_support_sessions") && msg.includes("does not exist")) {
      console.warn("[telegram-support] run sql/telegram_support_bot.sql");
      return;
    }
    throwDb(row.error, "upsert support session");
  }
}

async function loadSession(chatId: string): Promise<SupportCategoryId | null> {
  const row = await supabase
    .from("telegram_support_sessions")
    .select("pending_category")
    .eq("telegram_chat_id", chatId)
    .maybeSingle();
  if (row.error) {
    const msg = row.error.message.toLowerCase();
    if (msg.includes("telegram_support_sessions") && msg.includes("does not exist")) return null;
    throwDb(row.error, "load support session");
  }
  const raw = row.data?.pending_category;
  if (typeof raw !== "string") return null;
  return supportCategoryById(raw) ? (raw as SupportCategoryId) : null;
}

async function clearSession(chatId: string): Promise<void> {
  await supabase.from("telegram_support_sessions").delete().eq("telegram_chat_id", chatId);
}

async function resolveProfileId(telegramUserId: number): Promise<string | null> {
  const row = await supabase
    .from("profiles")
    .select("id")
    .eq("telegram_user_id", String(telegramUserId))
    .maybeSingle();
  if (row.error) return null;
  return (row.data?.id as string | undefined) ?? null;
}

async function notifyAdminTicket(input: {
  ticketId: string;
  categoryLabel: string;
  categoryId: SupportCategoryId;
  body: string;
  telegramUserId: number;
  telegramUsername: string | null;
  profileId: string | null;
}): Promise<void> {
  const adminChat = config.ADMIN_TELEGRAM_CHAT_ID?.trim();
  if (!adminChat) {
    console.warn("[telegram-support] ADMIN_TELEGRAM_CHAT_ID unset; ticket logged only", input.ticketId);
    return;
  }
  const lines = [
    `<b>Support #${escapeHtml(input.ticketId.slice(0, 8))}</b>`,
    `<b>Category:</b> ${escapeHtml(input.categoryLabel)}`,
    `<b>Telegram:</b> ${input.telegramUsername ? `@${escapeHtml(input.telegramUsername)}` : "—"} (${input.telegramUserId})`,
  ];
  if (input.profileId) lines.push(`<b>RaidHive profile:</b> <code>${escapeHtml(input.profileId)}</code>`);
  lines.push("", escapeHtml(input.body.slice(0, 3500)));
  await sendTelegramChatMessage(adminChat, lines.join("\n"));
}

async function createTicket(input: {
  categoryId: SupportCategoryId;
  body: string;
  telegramChatId: string;
  telegramUserId: number;
  telegramUsername: string | null;
}): Promise<string | null> {
  const profileId = await resolveProfileId(input.telegramUserId);
  const inserted = await supabase
    .from("support_tickets")
    .insert({
      category: input.categoryId,
      body: input.body.slice(0, MAX_BODY_LEN),
      telegram_chat_id: input.telegramChatId,
      telegram_user_id: String(input.telegramUserId),
      telegram_username: input.telegramUsername,
      profile_id: profileId,
      status: "open",
    })
    .select("id")
    .single();
  if (inserted.error) {
    const msg = inserted.error.message.toLowerCase();
    if (msg.includes("support_tickets") && msg.includes("does not exist")) {
      console.error("[telegram-support] support_tickets table missing — run sql/telegram_support_bot.sql");
      return null;
    }
    throwDb(inserted.error, "insert support ticket");
  }
  return inserted.data.id as string;
}

async function sendMainMenu(chatId: number): Promise<void> {
  await sendTelegramChatMessage(chatId, welcomeText(), {
    replyMarkup: supportCategoryKeyboard(),
  });
}

async function onStart(chatId: number): Promise<void> {
  await clearSession(String(chatId));
  await sendMainMenu(chatId);
}

async function onCategoryPicked(chatId: number, categoryId: SupportCategoryId): Promise<void> {
  const cat = supportCategoryById(categoryId)!;
  await upsertSession(String(chatId), categoryId);
  await sendTelegramChatMessage(
    chatId,
    `<b>${escapeHtml(cat.label)}</b>\n\n${escapeHtml(cat.prompt)}\n\nSend your message as <b>one reply</b> (min ${MIN_BODY_LEN} characters).`,
  );
}

async function onTextMessage(chatId: number, from: TelegramUser, text: string): Promise<void> {
  const trimmed = text.trim();
  if (trimmed === "/start" || trimmed.startsWith("/start ")) {
    await onStart(chatId);
    return;
  }

  const pending = await loadSession(String(chatId));
  if (!pending) {
    await sendTelegramChatMessage(
      chatId,
      "Choose a support topic from the menu first.",
      { replyMarkup: supportCategoryKeyboard() },
    );
    return;
  }

  if (trimmed.length < MIN_BODY_LEN) {
    await sendTelegramChatMessage(chatId, `Please send a bit more detail (at least ${MIN_BODY_LEN} characters).`);
    return;
  }

  const cat = supportCategoryById(pending)!;
  const ticketId = await createTicket({
    categoryId: pending,
    body: trimmed,
    telegramChatId: String(chatId),
    telegramUserId: from.id,
    telegramUsername: from.username?.trim() || null,
  });

  await clearSession(String(chatId));

  if (!ticketId) {
    await sendTelegramChatMessage(
      chatId,
      "We could not save your ticket right now. Email support via the website or try again later.",
    );
    return;
  }

  await notifyAdminTicket({
    ticketId,
    categoryId: pending,
    categoryLabel: cat.label,
    body: trimmed,
    telegramUserId: from.id,
    telegramUsername: from.username?.trim() || null,
    profileId: await resolveProfileId(from.id),
  });

  await sendTelegramChatMessage(
    chatId,
    [
      `Thanks — ticket <b>#${escapeHtml(ticketId.slice(0, 8))}</b> is open.`,
      "We’ll follow up here in Telegram when we can.",
      "",
      "Send /start to open another topic.",
    ].join("\n"),
  );
}

export async function handleTelegramSupportUpdate(update: TelegramUpdate): Promise<void> {
  if (update.callback_query?.data) {
    const categoryId = parseCategoryCallbackData(update.callback_query.data);
    const chatId = update.callback_query.message?.chat.id;
    if (categoryId && chatId) {
      await answerCallbackQuery(update.callback_query.id, supportCategoryById(categoryId)?.label);
      await onCategoryPicked(chatId, categoryId);
    } else {
      await answerCallbackQuery(update.callback_query.id);
    }
    return;
  }

  const message = update.message;
  if (!message?.text || !message.from) return;
  if (message.chat.type !== "private") return;

  await onTextMessage(message.chat.id, message.from, message.text);
}

export async function markTelegramUpdateProcessed(updateId: number): Promise<boolean> {
  const row = await supabase.from("telegram_webhook_updates").insert({ update_id: updateId });
  if (row.error) {
    if (row.error.code === "23505") return false;
    const msg = row.error.message.toLowerCase();
    if (msg.includes("telegram_webhook_updates") && msg.includes("does not exist")) return true;
    throwDb(row.error, "telegram webhook idempotency");
  }
  return true;
}