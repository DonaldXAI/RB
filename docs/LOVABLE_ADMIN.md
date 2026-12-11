# RaidHive admin — Lovable build plan

**API base:** `VITE_API_URL` (Render).  
**Auth:** Escrow-wallet **SIWS only** on `/api/admin/*` (never Supabase Bearer).

## Step 1 — Shell + SIWS (this sprint)

| Item | Detail |
|------|--------|
| Route | `/admin` (hidden link ok; no public nav required) |
| Config | `GET /api/admin/auth/config` (no auth) → `escrowWallet`, `auth.ttlMs`, header names, `signInMessageFormat` |
| Wallet | Connect Solana wallet; **only** `escrowWallet` may use admin |
| Sign | Build message from format; `nonce` = 16+ char url-safe random; `Issued At` = same instant as `x-admin-timestamp` header (ISO) |
| Headers | Every admin request: `x-admin-wallet`, `x-admin-message`, `x-admin-signature` (base58), `x-admin-nonce`, `x-admin-timestamp` |
| Smoke test | `GET /api/admin/payouts?status=queued&limit=5` |
| Session | Re-sign when 401/403 or after ~3 min; store signature in memory only |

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

## Step 5 — Campaigns + ads

`POST /api/admin/campaigns/status` — `{ campaignId, status: "active"|"paused"|"hidden" }`  
`GET /api/admin/ads/fulfillment`  
`PATCH /api/admin/ads/:id/fulfillment` — `{ addonId, status: "completed"|"skipped" }`  
`POST /api/admin/ads/:id/takedown`

## Step 6 — $RHIVE buyback (optional)

`GET /api/admin/rhive/revenue-summary?periodStart=&periodEnd=`  
`POST /api/admin/rhive/buyback-receipt`  
`POST /api/admin/rhive/buyback-receipt/:id/broadcast`

---

Errors: `{ "error": "message" }`. Render env must have `ESCROW_WALLET_ADDRESS` matching the wallet you sign with.