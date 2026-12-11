# RaidHive admin — Lovable build plan

**API base:** `VITE_API_URL` (Render).  
**Auth:** Escrow-wallet **SIWS only** on `/api/admin/*` (never Supabase Bearer).

## Step 1 — Shell + SIWS (this sprint)

**Where to open admin (intentional):** The `/admin` UI is **preview-only**. On `raidhive.xyz` / `www.raidhive.xyz` the app shows a decoy **“Page not found”** (not a routing bug). Ops use **Lovable preview** (`*.lovableproject.com`, `id-preview--*.lovable.app`, or local dev) with **`VITE_SHOW_ADMIN=true`**.

Render CORS already allows those Lovable origins plus www — the admin **API** is on Render; only the **React shell** is hidden on the public domain. Security is **escrow SIWS**, not URL secrecy (do not rely on the fake 404 alone).

| Item | Detail |
|------|--------|
| Route | `/admin` (hidden link ok; no public nav required) |
| Config | `GET /api/admin/auth/config` (no auth) → `escrowWallet`, `auth.ttlMs`, header names, `signInMessageFormat` |
| Wallet | Connect Solana wallet; **only** `escrowWallet` may use admin |
| Sign | **Per API call:** new `nonce` + message including `Request: GET /api/admin/...` (exact `METHOD`, path, and query). `Issued At` = `x-admin-timestamp` (ISO). See `signInMessageExample` on `/api/admin/auth/config`. |
| Headers | `x-admin-wallet`, **`x-admin-message`** (base64url UTF-8), **`x-admin-message-encoding: base64url`**, `x-admin-signature` (base58), **`x-admin-nonce`** (single-use), `x-admin-timestamp` |
| Verify | `signMessage(bytes)` then `bs58.encode(signature)`. **No Bearer.** Same header set cannot be replayed (nonce consumed once; `Request` line must match the call). |
| Smoke test | Sign for `GET /api/admin/payouts?status=queued&limit=1` → 200 `{ ok, payouts }` |
| Wallet UX | **Sign each API call** (new nonce + `Request` line). Sequential `adminFetch` is fine — only one Phantom prompt at a time. TTL ~3 min on `Issued At`. |
| Client drift | **All** admin surfaces (main `/admin` tabs **and** any legacy **treasury payout** screen) must share the same `adminFetch` — not the old single-line message without `Request:` / base64url. |

## Step 2 — Compliance queue

Pools with `totalBudgetUsdc` ≥ `CAMPAIGN_ADMIN_REVIEW_MIN_USDC` (500 default) launch as **`pending_admin_review`** until approved.

| Method | Path |
|--------|------|
| GET | `/api/admin/campaigns?status=pending_admin_review&limit=50` |
| POST | `/api/admin/campaigns/compliance-review` |

List rows are **camelCase** (`campaignId`, `projectBrief`, `bountyRates`, `founder.xUsername`, …).

Approve body: `{ "campaignId": "uuid", "decision": "approve" }` → status **`awaiting_deposit`**.  
Reject body: `{ "campaignId": "uuid", "decision": "reject", "reason": "required text" }` → status **`hidden`**.

Approve runs server compliance again — **400** if brief still fails policy (show `error` toast).

## Step 3 — Payouts

Admin sends USDC **from escrow** on-chain, then confirms with the tx signature (Helius verifies recipients + net amounts).

| Method | Path |
|--------|------|
| GET | `/api/admin/payouts?status=queued` (also `paid` / `rejected`) |
| POST | `/api/admin/payouts/batch-preview` — `{ requestIds[] }` → `totalNetUsdc`, `transfers[]` |
| POST | `/api/admin/payouts/confirm` — `{ requestIds[], payoutTxHash }` |
| POST | `/api/admin/payouts/reject` — `{ requestId, rejectionReason, refundBalance }` |

List items are camelCase (`payoutRequestId`, `netAmountUsdc`, `requestType`, `user`, `campaign`).

`requestType`: `raider_payout` | `campaign_refund`. Confirm supports **batch** (max 50 ids); same tx can pay multiple destinations if amounts match.

## Step 4 — Submissions + users

| Method | Path |
|--------|------|
| GET | `/api/admin/submissions?limit=50&status=verified\|rejected&flagged=true` |
| POST | `/api/admin/submissions/override` |
| GET | `/api/admin/users?q=&limit=50` |
| POST | `/api/admin/users/moderate` |

**Override** `{ submissionId, decision: "approve" \| "reject_strike", reason }`  
- `approve` — forces **verified** (budget must cover `earnedUsdc`); starts vesting.  
- `reject_strike` — rejects and adds a **strike** (reverses pending/vested funds per RPC rules).

**Moderate** `{ userId, action: "add_strike" \| "reset_strikes" \| "ban" \| "unban" }`

List responses are **camelCase** with nested `raider` / `campaign` on submissions.

## Step 5 — Campaign status + ad ops

### Campaign lifecycle (ops)

| Method | Path |
|--------|------|
| GET | `/api/admin/campaigns?status=active&limit=50` (also `paused`, `hidden`, `awaiting_deposit`, …) |
| POST | `/api/admin/campaigns/status` |

**Status** body: `{ "campaignId": "uuid", "status": "active" | "paused" | "hidden" }`  
Success: `{ ok, campaignId, status, campaign: { campaignId, status }, message }`  
Use **`hidden`** to delist; **`paused`** stops new raids; **`active`** restores a funded pool.

### Banner add-on fulfillment + takedown

Manual add-ons (`x_channel_boost`, `x_pin`) need team completion. Auto add-ons (Telegram) usually complete when the slot goes live — admin can still mark **completed** / **skipped**.

| Method | Path |
|--------|------|
| GET | `/api/admin/ads/fulfillment` — bookings with add-ons + `pending[]` queue |
| GET | `/api/admin/ads/bookings?status=active` — takedown list (`all` = active/queued/scheduled/reserved) |
| PATCH | `/api/admin/ads/:bookingId/fulfillment` |
| POST | `/api/admin/ads/:bookingId/takedown` |

**Fulfillment PATCH** `{ "addonId": "x_channel_boost" | "x_pin" | "telegram_channel_boost" | "telegram_pin", "status": "completed" | "skipped" }`

**Takedown** — no body. Sets booking **`refunded`**, ends slot; if it was **active**, promotes next **queued** banner when a slot is free (409 if already ended).

## Step 6 — $RHIVE buyback (optional)

Weekly ops: preview RaidHive USDC revenue for a date range, record on-chain buyback/burn, broadcast to Telegram (or let **Sunday 21:00 UTC cron** send pending receipts).

| Method | Path |
|--------|------|
| GET | `/api/admin/rhive/revenue-summary?periodStart=&periodEnd=` (ISO datetimes, end &gt; start) |
| GET | `/api/admin/rhive/buyback-receipts?limit=50&pendingTelegram=true` |
| POST | `/api/admin/rhive/buyback-receipt` |
| POST | `/api/admin/rhive/buyback-receipt/:receiptId/broadcast` |

**Revenue summary** → `raidhiveRevenueUsdc`, `campaignFeesUsdc`, `adBannerRevenueUsdc`, `notes`.

**Create receipt** body:
```json
{
  "periodStart": "2026-12-01T00:00:00.000Z",
  "periodEnd": "2026-12-08T00:00:00.000Z",
  "raidhiveRevenueUsdc": 1234.56,
  "rhiveBoughtBack": 500000,
  "rhiveBurned": 500000,
  "burnTxSignature": "<solana-tx-sig>",
  "broadcastNow": false
}
```

List/create/broadcast responses use **camelCase** `receipt` (`receiptId`, `burnTxUrl`, `telegramPending`, …).

**Render:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID` (bot must be channel admin).

---

Errors: `{ "error": "message" }`. Render env must have `ESCROW_WALLET_ADDRESS` matching the wallet you sign with.