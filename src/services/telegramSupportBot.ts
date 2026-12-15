import { config, supabase, throwDb } from "../config.js";
import {
  parseSupportMenuCallback,
  supportCategoryById,
  type SupportCategoryId,
} from "../lib/telegramSupportCategories.js";
import {
  answerCallbackQuery,
  editTelegramChatMessage,
  sendTelegramChatMessage,
  supportBackKeyboard,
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
    message?: { message_id: number; chat: { id: number } };
  };
};

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function announcementsChannelLink(): string {
  const user = config.TELEGRAM_CHANNEL_USERNAME ?? "RaidHive";
  const href = `https://t.me/${user}`;
  return `<a href="${href}">@${escapeHtml(user)}</a>`;
}

function welcomeText(): string {
  const site = config.FRONTEND_ORIGIN?.trim() || "https://www.raidhive.xyz";
  const callers = `${site.replace(/\/$/, "")}/callers`;
  return [
    "<b>RaidHive Support</b>",
    "",
    "Pick a topic below. We’ll ask for one message with details.",
    "",
    `<b>Product:</b> RaidHive Bounties + Verified Caller Analytics`,
    `<a href="${callers}">Verified Callers</a> · <a href="https://token.raidhive.xyz">$RHIVE token</a>`,
    "",
    `Announcements: our Telegram channel ${announcementsChannelLink()}.`,
    "This bot is for <b>private support</b> only.",
    "",
    "Never share seed phrases or private keys.",
  ].join("\n");
}

function isAdminTelegramChat(chatId: number): boolean {
  const admin = config.ADMIN_TELEGRAM_CHAT_ID?.trim();
  if (!admin) return false;
  return String(chatId) === admin;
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
  const shortId = input.ticketId.slice(0, 8);
  lines.push(
    "",
    `<i>Reply to user (they only see “RaidHive Support”):</i>`,
    `<code>/reply ${shortId} your message</code>`,
    `<i>Close when resolved:</i> <code>/close ${shortId}</code>`,
  );
  await sendTelegramChatMessage(adminChat, lines.join("\n"));
}

type OpenTicketRow = {
  id: string;
  category: string;
};

async function loadOpenTicketForChat(telegramChatId: string): Promise<OpenTicketRow | null> {
  const row = await supabase
    .from("support_tickets")
    .select("id, category")
    .eq("telegram_chat_id", telegramChatId)
    .eq("status", "open")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (row.error) {
    const msg = row.error.message.toLowerCase();
    if (msg.includes("support_tickets") && msg.includes("does not exist")) return null;
    throwDb(row.error, "load open support ticket");
  }
  if (!row.data?.id) return null;
  return row.data as OpenTicketRow;
}

async function notifyAdminFollowUp(input: {
  ticketId: string;
  categoryLabel: string;
  body: string;
  telegramUserId: number;
  telegramUsername: string | null;
}): Promise<void> {
  const adminChat = config.ADMIN_TELEGRAM_CHAT_ID?.trim();
  if (!adminChat) {
    console.warn("[telegram-support] ADMIN_TELEGRAM_CHAT_ID unset; follow-up logged only", input.ticketId);
    return;
  }
  const shortId = input.ticketId.slice(0, 8);
  const lines = [
    `<b>Follow-up #${escapeHtml(shortId)}</b>`,
    `<b>Category:</b> ${escapeHtml(input.categoryLabel)}`,
    `<b>Telegram:</b> ${input.telegramUsername ? `@${escapeHtml(input.telegramUsername)}` : "—"} (${input.telegramUserId})`,
    "",
    escapeHtml(input.body.slice(0, 3500)),
    "",
    `<i>Reply:</i> <code>/reply ${shortId} your message</code>`,
    `<i>Close thread:</i> <code>/close ${shortId}</code>`,
  ];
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

async function sendMainMenu(chatId: number, editMessageId?: number): Promise<void> {
  const text = welcomeText();
  const replyMarkup = supportCategoryKeyboard();
  if (editMessageId !== undefined) {
    const edited = await editTelegramChatMessage(chatId, editMessageId, text, { replyMarkup });
    if (edited) return;
  }
  await sendTelegramChatMessage(chatId, text, { replyMarkup });
}

async function onStart(chatId: number): Promise<void> {
  await clearSession(String(chatId));
  await sendMainMenu(chatId);
}

function categoryPromptText(categoryId: SupportCategoryId): string {
  const cat = supportCategoryById(categoryId)!;
  return `<b>${escapeHtml(cat.label)}</b>\n\n${escapeHtml(cat.prompt)}\n\nSend your message as <b>one reply</b> (min ${MIN_BODY_LEN} characters).`;
}

async function onCategoryPicked(chatId: number, categoryId: SupportCategoryId, editMessageId?: number): Promise<void> {
  await upsertSession(String(chatId), categoryId);
  const text = categoryPromptText(categoryId);
  const replyMarkup = supportBackKeyboard();
  if (editMessageId !== undefined) {
    const edited = await editTelegramChatMessage(chatId, editMessageId, text, { replyMarkup });
    if (edited) return;
  }
  await sendTelegramChatMessage(chatId, text, { replyMarkup });
}

async function findTicketByIdPrefix(prefix: string): Promise<{
  id: string;
  telegram_chat_id: string;
  status: string;
} | null> {
  const recent = await supabase
    .from("support_tickets")
    .select("id, telegram_chat_id, status")
    .order("created_at", { ascending: false })
    .limit(80);
  if (recent.error) {
    const msg = recent.error.message.toLowerCase();
    if (msg.includes("support_tickets") && msg.includes("does not exist")) return null;
    throwDb(recent.error, "load tickets for admin");
  }
  return (recent.data ?? []).find((row) => String(row.id).toLowerCase().startsWith(prefix.toLowerCase())) ?? null;
}

async function handleAdminSupportReply(chatId: number, text: string): Promise<boolean> {
  if (!isAdminTelegramChat(chatId)) return false;

  const trimmed = text.trim();
  if (trimmed === "/supporthelp" || trimmed === "/reply") {
    await sendTelegramChatMessage(
      chatId,
      [
        "<b>Support replies</b>",
        "Users only see messages from <b>RaidHive Support</b> (your Telegram identity is not shown).",
        "",
        "Format:",
        "<code>/reply TICKETID message</code>",
        "<code>/close TICKETID</code> — end thread; user must /start for a new topic",
        "",
        "TICKETID = first 8 characters from the ticket notification.",
      ].join("\n"),
    );
    return true;
  }

  const closeMatch = trimmed.match(/^\/close\s+([0-9a-fA-F]{8})\s*$/);
  if (closeMatch) {
    const prefix = closeMatch[1].toLowerCase();
    const ticket = await findTicketByIdPrefix(prefix);
    if (!ticket) {
      await sendTelegramChatMessage(chatId, `No ticket found starting with <code>${escapeHtml(prefix)}</code>.`);
      return true;
    }
    const updated = await supabase.from("support_tickets").update({ status: "closed" }).eq("id", ticket.id);
    if (updated.error) throwDb(updated.error, "close support ticket");
    await sendTelegramChatMessage(chatId, `Closed ticket <code>#${escapeHtml(prefix)}</code>.`);
    const userChatId = ticket.telegram_chat_id as string;
    await sendTelegramChatMessage(
      userChatId,
      [
        "<b>RaidHive Support</b>",
        "",
        "This conversation is closed. If you need more help, send /start to open a new topic.",
      ].join("\n"),
    );
    return true;
  }

  const match = trimmed.match(/^\/reply\s+([0-9a-fA-F]{8})\s+([\s\S]+)$/);
  if (!match) return false;

  const prefix = match[1].toLowerCase();
  const replyBody = match[2].trim();
  if (replyBody.length < 1) {
    await sendTelegramChatMessage(chatId, "Add a message after the ticket id. Example: <code>/reply abc12345 Thanks for reaching out…</code>");
    return true;
  }

  const ticket = await findTicketByIdPrefix(prefix);
  if (!ticket) {
    await sendTelegramChatMessage(chatId, `No ticket found starting with <code>${escapeHtml(prefix)}</code>.`);
    return true;
  }

  const userChatId = ticket.telegram_chat_id as string;
  const sent = await sendTelegramChatMessage(
    userChatId,
    ["<b>RaidHive Support</b>", "", escapeHtml(replyBody.slice(0, 3500))].join("\n"),
  );
  if (!sent) {
    await sendTelegramChatMessage(chatId, "Could not deliver to the user (they may have blocked the bot).");
    return true;
  }

  await sendTelegramChatMessage(
    chatId,
    `Sent to user for ticket <code>#${escapeHtml(String(ticket.id).slice(0, 8))}</code>.`,
  );
  return true;
}

async function onTextMessage(chatId: number, from: TelegramUser, text: string): Promise<void> {
  const trimmed = text.trim();
  if (trimmed === "/start" || trimmed.startsWith("/start ")) {
    await onStart(chatId);
    return;
  }

  const pending = await loadSession(String(chatId));
  if (!pending) {
    const openTicket = await loadOpenTicketForChat(String(chatId));
    if (openTicket) {
      if (trimmed.length < MIN_BODY_LEN) {
        await sendTelegramChatMessage(
          chatId,
          `Please send a bit more detail (at least ${MIN_BODY_LEN} characters), or send /start for a new topic.`,
        );
        return;
      }
      const cat = supportCategoryById(openTicket.category);
      await notifyAdminFollowUp({
        ticketId: openTicket.id,
        categoryLabel: cat?.label ?? openTicket.category,
        body: trimmed,
        telegramUserId: from.id,
        telegramUsername: from.username?.trim() || null,
      });
      await sendTelegramChatMessage(
        chatId,
        `Message sent for ticket <b>#${escapeHtml(openTicket.id.slice(0, 8))}</b>. We’ll reply here.`,
      );
      return;
    }

    await sendTelegramChatMessage(
      chatId,
      "Choose a support topic below, or send /start to see the menu.",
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
      "We could not save your ticket right now. Try again in a few minutes or send /start.",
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
      "We’ll reply here in Telegram.",
      "",
      "You can keep replying in this chat until the issue is resolved.",
      "Send /start anytime to open a <b>new</b> topic.",
    ].join("\n"),
  );
}

export async function handleTelegramSupportUpdate(update: TelegramUpdate): Promise<void> {
  if (update.callback_query?.data) {
    const callbackQueryId = update.callback_query.id;
    // Stop the loading spinner immediately (before DB / editMessage).
    await answerCallbackQuery(callbackQueryId);

    const menuAction = parseSupportMenuCallback(update.callback_query.data);
    const callbackMessage = update.callback_query.message;
    const chatId = callbackMessage?.chat.id;
    const messageId = callbackMessage?.message_id;
    if (menuAction === "back" && chatId) {
      await clearSession(String(chatId));
      await sendMainMenu(chatId, messageId);
      return;
    }
    if (menuAction && menuAction !== "back" && chatId) {
      await onCategoryPicked(chatId, menuAction, messageId);
      return;
    }
    return;
  }

  const message = update.message;
  if (!message?.text || !message.from) return;

  const handledAdmin = await handleAdminSupportReply(message.chat.id, message.text);
  if (handledAdmin) return;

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

export async function releaseTelegramUpdateProcessed(updateId: number): Promise<void> {
  const row = await supabase.from("telegram_webhook_updates").delete().eq("update_id", updateId);
  if (row.error) {
    const msg = row.error.message.toLowerCase();
    if (msg.includes("telegram_webhook_updates") && msg.includes("does not exist")) return;
    console.error("[telegram-support] release update id failed", row.error.message);
  }
}

function chatIdFromUpdate(update: TelegramUpdate): number | null {
  return (
    update.callback_query?.message?.chat.id ??
    update.message?.chat.id ??
    null
  );
}

async function notifySupportProcessingError(update: TelegramUpdate): Promise<void> {
  const chatId = chatIdFromUpdate(update);
  if (chatId === null) return;
  await sendTelegramChatMessage(
    chatId,
    "Something went wrong on our side. Please tap /start and try again in a moment.",
  );
}

/** Fire-and-forget entry from the webhook route (after HTTP 200). */
export function processTelegramSupportWebhook(body: unknown, updateId: number): void {
  void (async () => {
    const update = body as TelegramUpdate;
    const isNew = await markTelegramUpdateProcessed(updateId);
    if (!isNew) return;

    try {
      await handleTelegramSupportUpdate(update);
    } catch (error) {
      console.error("[telegram-support] update failed", updateId, error);
      await releaseTelegramUpdateProcessed(updateId);
      await notifySupportProcessingError(update);
    }
  })();
}