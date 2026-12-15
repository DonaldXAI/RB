# Telegram support bot (webhook)

Private user support via your existing `TELEGRAM_BOT_TOKEN`. Channel posts stay unchanged.

## Supabase

Run once: `sql/telegram_support_bot.sql`

## Render env

| Variable | Purpose |
|----------|---------|
| `TELEGRAM_BOT_TOKEN` | Same bot as channel broadcasts |
| `ADMIN_TELEGRAM_CHAT_ID` | Where tickets are forwarded (admin user or private ops chat id) |
| `TELEGRAM_WEBHOOK_SECRET` | Random secret (e.g. `openssl rand -hex 32`) |
| `TELEGRAM_BOT_USERNAME` | Bot `@name` without `@` — for `GET /api/support` deep link |

## Register webhook (once per deploy URL)

Replace `YOUR_SECRET` and call after deploy:

```bash
curl -s "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "content-type: application/json" \
  -d '{
    "url": "https://rb-d5yp.onrender.com/api/webhooks/telegram",
    "secret_token": "YOUR_SECRET",
    "allowed_updates": ["message", "callback_query"]
  }'
```

`TELEGRAM_WEBHOOK_SECRET` on Render must match `secret_token`.

Check:

```bash
curl -s "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
```

If the bot feels slow or silent after idle time, check `last_error_message` above and **Render cold start** (first request after ~15m idle can take 30–60s on a free instance). Use [Render paid](https://render.com) or an external uptime ping to `GET /health` every 10–14 minutes if you need always-warm.

## BotFather

- Users open `https://t.me/<BOT_USERNAME>?start=support` (from `GET /api/support` → `telegramDeepLink`).
- Channel link on the website can remain for announcements only.

## Frontend (Lovable)

`GET /api/support` → use `telegramDeepLink` for “Contact support” (not the public channel).

## Flow

1. `/start` → category keyboard (**17** topics, one button per row). Includes **Verified Callers**, **$RHIVE token & buybacks**, and bounty perks.
2. User picks category → prompt + **← Back to topics**; user sends one detailed message.
3. Ticket stored in `support_tickets`; copy sent to `ADMIN_TELEGRAM_CHAT_ID`.
4. User gets short ticket id; `/start` opens a new topic.

## Admin replies (anonymous to the user)

The user only sees messages signed **RaidHive Support** — not your personal Telegram username.

From the **admin chat** (`ADMIN_TELEGRAM_CHAT_ID`), reply:

```text
/reply abc12345 Your message to the user here
```

`abc12345` = first 8 chars of the ticket id in the notification.

While the ticket is **open**, the user can reply in the same bot chat (no category menu) — you get a **Follow-up** notification and use `/reply` again.

Close the thread when done:

```text
/close abc12345
```

Help: `/supporthelp`

## Support categories (code: `src/lib/telegramSupportCategories.ts`)

Account & login · Wallet & payouts · Change payout wallet · Eligibility / verified · **$RHIVE perks (bounties)** · **$RHIVE token & buybacks** · **Verified Callers** · Bounties & submissions · Founder / launch · Early Adopters · Bug / error · Security · Partnership / BD · Press / media · Ads & banners · Suggestions · Other

No SQL migration when adding categories (`support_tickets.category` is free text).