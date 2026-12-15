# RaidHive Render API — Lovable integration reference

**Base URL:** `https://rb-d5yp.onrender.com`  
**Env:** `VITE_API_URL=https://rb-d5yp.onrender.com` (no trailing slash)

## Authentication

| Audience | Headers |
|----------|---------|
| User routes | `Authorization: Bearer <supabase.access_token>` |
| Admin (`/api/admin/*`) | `x-admin-wallet`, `x-admin-message`, `x-admin-signature`, `x-admin-nonce`, `x-admin-timestamp` (escrow SIWS — not Bearer) |

**Errors:** `{ "error": "human-readable message" }` with HTTP status.

**Browser:** Supabase **anon** key only for auth + safe profile updates. Do **not** read/write `campaigns`, `submissions`, `payout_requests`, templates, or drafts via Supabase client (worker-only / RLS).

---

## 0. New Lovable-critical routes (deploy Render after pull)

| Need | Route |
|------|--------|
| Browse raids | `GET /api/campaigns/browse?limit=30&includeEnded=false` (no auth) |
| Launch new raid | `POST /api/campaigns/launch` (auth) → `awaiting_deposit` + `deposit` fee breakdown |
| Raider history | `GET /api/raids/history?limit=50` |
| Submit work | `POST /api/bounties/submit` or `POST /api/bounties/resubmit` (same body; aliases on `/api/raids/*`) |
| Bounty categories | `GET /api/bounties/categories` (no auth) — `urlOptional`, `mayUseXPost` |
| Receipts | `GET /api/payouts/receipts?limit=50` (payouts + founder deposit txs) |
| Signed-in verification pending | `GET /api/account/verification` → `{ status, flags, pending[] }` |
| Founder flags | `GET /api/founders/flags` → social/wallet gates + `campaignsAwaitingDeposit` |
| Official X (footer / links) | `GET /api/social` → `{ officialXUsername, officialXUrl }` (from Render `OFFICIAL_X_USERNAME`, no `@`) |
| **Contact support** (private Telegram bot) | `GET /api/support` → `{ telegramDeepLink, disclaimer }` — use **`telegramDeepLink`** for the button (not the announcements channel). Set Render `TELEGRAM_BOT_USERNAME`. Setup: `docs/TELEGRAM_SUPPORT_BOT.md` |
| **Verified Callers** (`/callers`) | `GET /api/callers/*`, `POST /api/callers/calls`, auth `POST /api/callers/claim`. SQL: `sql/callers_leaderboard.sql`. Lovable: `docs/LOVABLE_CALLERS.md`. Remove KickoffIQ links. |

### Homepage ads (3 visible + 3 queue)

**SQL (once):** `sql/ad_banner_three_visible.sql` in Supabase.

| Route | Purpose |
|-------|---------|
| `GET /api/ads/slots` | Public: 6 slots — `slotMeta[]` (`Space 01`–`06`, `section: visible \| queue`, `state: available \| booked`) |
| `POST /api/ads/reserve` | Auth: 15‑min hold |
| `GET /api/ads/availability` | Public **7-day UTC** calendar: `days[]` with `startsRemaining` (max **3**/day), `todayFull`, `message` |
| `GET /api/ads/addons` | Public add-ons + **`maxListTotalUsdc`** (435 list max) — **do not hardcode** client caps; pay **`totalUsdc`** from reserve/book |
| **Statuses** | API: `reserved` (15m hold), **`scheduled`** (paid, future start), `queued` (paid, waiting for a visible slot), `active`, `completed`… — **`booked` is not stored**; use `reserved` or `uiPhase` on `GET /api/ads/my-ads` |
| `POST /api/ads/reserve` | Auth: `{ startDate: "YYYY-MM-DD", addons?: string[] }` — **15 min** hold; `totalUsdc` |
| `POST /api/ads/book` | Auth: `startDate` + `headline` (include **`$TICKER`**, e.g. `$ACME`) + `imageUrl` + `targetUrl` (founder **website**) + optional **`promoXUrl`** (https X profile) + `txSignature` — banner runs **24h from midnight UTC** on that day |
| `POST /api/ads/:id/impression` | Count view — backend only increments **`active`** bookings (~12/min/IP) |
| `GET /api/click-links/:bookingId` | **Canonical ad click** — JSON `{ ok, targetUrl, clicks }` then client navigates (~24/min/IP) |
| `POST /api/ads/clicks`, `GET`/`POST /api/ads/:id/click` | **410** — use click-links only |

**UI:** Spaces **01–03** = live banners (`visible[]`). **04–06** = queued (`queue[]`). Grey **booked**, highlight **available**. User does not pick a slot number — next opening is automatic after reserve + pay. Upload banner to storage → `imageUrl` (https). **`headline`:** project name + **`$TICKER`** for Telegram promos. **`targetUrl`:** main site. **`promoXUrl`:** optional `https://x.com/...` when Telegram channel boost add-on is selected (second button beside site).

### $RHIVE tiers (RaidHive only)

**SQL (once):** `sql/profiles_rhive_tier.sql` in Supabase.

**Render env (at token launch):** `RHIVE_MINT_ADDRESS`, optional `RHIVE_SILVER_USD=50`, `RHIVE_GOLD_USD=250`. Until mint is set, `GET /api/rhive/config` returns `tiersEnabled: false`, `status: "coming_soon"`, and `disabledReason` — **normal today**, not a bug.

**Lovable:** Gate all $RHIVE UI (sync, perks enable, tier badges, discounted ads, pool timers) on `rhive.tiersEnabled === true` from `/api/rhive/config`. When false, hide or show “coming soon” and do not call `POST /api/rhive/sync` or perks routes (they return **503**).

**Optional for users:** $RHIVE does **not** replace eligibility or X pay badge payouts (holding can only shorten **time between** X re-checks when a payout wallet is linked). X/Telegram social verifies are optional (not payout gates). Checking tier is optional (`POST /api/rhive/sync`). **Perks apply only after** `POST /api/rhive/perks/enable` (wallet on profile). Without opt-in, raids behave as before (X `badge_multiplier` only, no pool timers, full founder/ad fees).

| Tier | USD held in profile wallet | RaidHive perks (when opted in) |
|------|----------------------------|----------------|
| Starter | &lt; $50 | Standard payouts, pool opens last |
| Silver | ≥ $50 | +5% payout (×1.05 after X badge), pool opens after 10m VIP window |
| Gold | ≥ $250 | +10% payout, 10m VIP pool, 10% off platform fee + ad slot |

| Route | Purpose |
|-------|---------|
| `GET /api/rhive/config` | Public thresholds + `utility` bundle (recheck, EA priority, queues, security caps) |
| `GET /api/rhive/utility` | Same `utility` object only |
| `GET /api/rhive/buybacks?limit=12` | Public weekly buyback/burn receipts (Solscan links) |
| `GET /api/rhive/tier?wallet=` | Read-only tier lookup (token page / Phantom) |
| `POST /api/account/wallet` | Auth: link payout wallet (`{ walletAddress }`) — one wallet per account |
| `GET /api/rhive/me` | Auth: cached tier for linked `wallet_address` |
| `POST /api/rhive/sync` | Auth: optional tier check (display only) |
| `POST /api/rhive/perks/enable` | Auth: turn on holder perks (refresh tier) |
| `POST /api/rhive/perks/disable` | Auth: turn off holder perks (X/eligibility unchanged) |
| `GET /api/rhive/campaign-access/:campaignId` | Auth: `canRaidNow`, `opensAt` (only if opted in) |

**Enforcement (opt-in only):** `POST /api/verify` applies payout bonus + pool windows when `perksActive`. Founder fees / ad discount when founder opted in. `POST /api/ads/book` accepts **$90** USDC for opted-in Gold.

**Lovable:** Settings toggle → `perks/enable` | `perks/disable`; “Check my tier” → `sync` without enabling; show `perksActive` from `GET /api/rhive/me`. Prefer `POST /api/account/wallet` over raw Supabase wallet updates (exclusivity checks). **Leaderboard:** show `rhiveGoldSpotlight` when true (Gold + perks). **Token page / dashboard:** `GET /api/rhive/buybacks`. **EA apply:** gate submit on `GET /api/early-adopters/apply/status` → `canSubmitApplication` and `rhiveApply.meetsRhiveMinimum` (min `utility.earlyAdoptersApply.minApplyUsd`, default $100). Priority badge when `rhiveApply.rhivePriorityReview` (≥ `priorityReviewUsd`).

**Security (server-enforced):** perks re-checked on bounty submit + payout request (auto-disable if below Silver); first payout ≥1 day after verification (`MIN_DAYS_VERIFIED_BEFORE_PAYOUT`); eligibility AI reviews capped per UTC day; `user_security_events` when SQL applied (`sql/rhive_utility_extensions.sql`).

### Telegram channel broadcasts (backend → `@RaidHive` channel)

**SQL:** `sql/campaign_telegram_broadcasts.sql`, `sql/rhive_buyback_receipts.sql`

| Event | Trigger | Buttons |
|-------|---------|--------|
| New raid funded | `verify-deposit` → campaign `active` | Row 1: **View bounty** + **RaidHive** (www); optional **project site** row; footer **Verified Callers** + **$RHIVE Token** |
| Pool ~80% full | verified raid when `remaining ≤ 20%` of budget | Row 1: **Submit work**. Same footer |
| Raid completed | campaign `status=completed` | Row 1: **Launch a pool**. Same footer |
| Sunday buyback | Cron + pending `rhive_buyback_receipts` row | Footer **RaidHive** + **Verified Callers** + **$RHIVE Token**; then **Solscan** tx |
| Founder ad (Telegram boost) | Booking goes `active` + add-on | Row 1: **`$TICKER` Site** + **`𝕏 $TICKER`** (from `headline` / `promoXUrl`). Same ecosystem footer |

**Bot:** Telegram bot must be **admin** on the channel (`TELEGRAM_CHANNEL_ID`). **Admin:** `POST /api/admin/rhive/buyback-receipt` (optional `broadcastNow: true`); revenue helper `GET /api/admin/rhive/revenue-summary?periodStart=&periodEnd=`.

---

## 1. Campaign & history reads

### Browse active raids (public)

`GET /api/campaigns/browse` — no Bearer required.

```json
{ "ok": true, "campaigns": [ { "campaignId", "projectName", "baseRates", "remainingBudgetUsdc", "endsAt", ... } ] }
```

`GET /api/campaigns/:campaignId` — public detail (ended + deep links; not limited to browse). `acceptingSubmissions` when `active` and before `endsAt`. `hidden` → 404.

### Launch campaign (founder)

`GET /api/campaigns/launch-config` — public: `{ durationOptions, defaultDurationHours: 72, minPoolUsdc: 50, maxFounderEndExtensions: 2, founderRefundsEnabled: false, endExtensionExtraHours: [24,48,72] }`. **Use this for the pool duration picker** (do not hardcode).

Allowed **`durationHours` on launch** (bounty **pool** lifetime only): **24, 48, 72, 168** (7 days). Default **72** if omitted. **Do not send `durationHours: 2`** — that is invalid. A **“Launch Spotlight”** (or similar) paid boost is **`boostFeeUsdc` / `boost_fee_usdc`** on the same `POST /api/campaigns/launch` body, not a separate duration field.

`POST /api/campaigns/launch` — `projectBrief`, `deliverableRequirements`, `bountyRates` / `baseRates`, `complianceAcknowledged: true`, optional `requiresXPost`, `disclosureRequired` (default true), optional **`promoTicker`**, optional **`projectUrl`**, optional **`durationHours`** (pool only), optional **`boostFeeUsdc`**. Min pool **50 USDC**. Regex + OpenAI compliance on launch (**fail-closed** if AI unavailable).

**Lovable — launch bounty form:** (1) Duration chips from `GET /api/campaigns/launch-config` — include **72 hours** between 48h and 7 days. Send `durationHours` on launch. (2) Optional **Token ticker** → `promoTicker` (persist in drafts). (3) Optional **Project link** → `projectUrl` (https only) — show on bounty detail + Telegram; was on old launch form, re-add if missing. Persist in drafts. (4) **Founder value-for-money UI** — see **`docs/FOUNDER_AI_GRADING.md`** (callouts on `projectBrief` / `deliverableRequirements`, rubric min-length warning, dashboard copy).

**AI grading (founders):** Per-submission pass/fail against **`deliverableRequirements`** + **`projectBrief`**; not winner-take-all; no manual approve. Details + Lovable copy blocks: **`docs/FOUNDER_AI_GRADING.md`**.

If `totalBudgetUsdc` ≥ `CAMPAIGN_ADMIN_REVIEW_MIN_USDC` (default 500): `status` = `pending_admin_review`, `deposit` = null until admin approves.

```json
{
  "ok": true,
  "campaign": { ... },
  "status": "awaiting_deposit | pending_admin_review",
  "pendingAdminReview": false,
  "adminReviewMinUsdc": 500,
  "deposit": { "escrowUsdc", "revenueUsdc", "platformFeeUsdc", "boostFeeUsdc" }
}
```

Admin: `GET /api/admin/campaigns?status=pending_admin_review` → `POST /api/admin/campaigns/compliance-review` `{ "campaignId", "decision": "approve" | "reject", "reason" }` (reason required on reject). Approve re-runs compliance scan.

**Unpaid checkout recovery:** `GET /api/campaigns/:campaignId/deposit` (auth, founder-owned). Response includes **`depositInstructions`** (preferred) and the **same fields at the top level** (`escrowWallet`, `revenueWallet`, `usdcMint`, `deposit`, `payment`, `verify`, `canDeposit`, **`manualPayment`**, …). `usdcMint` is always set (mainnet USDC). When `canDeposit` and `deposit.revenueUsdc > 0`, `payment.singleTransaction` and `payment.splitTransactions` are both true — **default verify UI is still single signature** (`verify.defaultMode: "single_signature"`; omit `revenue_tx_hash` when one tx paid both legs). Also on `GET /api/founders/performance` per-row `depositInstructions`. Load on every deposit page; do not rely only on `POST /launch`.

**Manual deposit / QR (important):** `manualPayment.qrEncoding` is **`wallet_address_only`**. Encode **`manualPayment.legs[].qrText`** (plain Solana address) in QR codes. **Do not** QR-encode `solana:…?amount=&spl-token=` — many wallets show “invalid address”. Show `manualPayment.singleTransaction.steps` as the primary copy when both escrow + revenue apply. Two QRs = two destinations (not two optional payments unless user chooses split verify mode).

**Stuck after pay / failed verify:** `GET /api/campaigns/:campaignId/deposit/tx-check?signature=<deposit_tx_hash>` returns `coversEscrow`, `coversRevenue`, `verifyMode`, and `suggestedVerify` without changing server state. If `finalized: false`, poll again (tx not indexed yet). On `verify-deposit` **400**, body includes `{ error, recovery }` (`stillAwaitingDeposit`, `retryVerifyAllowed`, `hint`, `txCheckPath`). **Do not** keep pay disabled or force two signature fields when `verifyMode` is `single_signature` — re-enable verify and retry.

Then `POST /api/campaigns/verify-deposit` (only when `awaiting_deposit`).

**Creator disclosure:** enforced server-side only when submitting a **public X post** (status URL or `requiresXPost`); in-app bounties skip `#ad` checks.

### Founder review vs payment (important)

**Founders do not approve each submission.** `POST /api/bounties/submit` runs **AI grading** on the server; if approved, escrow is debited immediately (`verified`) and the creator’s balance moves to **pending USDC** (vesting, default **12h**) — not a founder checkbox.

**What founders see:** `GET /api/campaigns/:campaignId/submissions` returns **full** `deliverableText` + `deliverableUrl` for every submission (verified and rejected). This is **not** a blurred snapshot. Treat the dashboard as sensitive: rejected work is visible to the founder but **was not paid**.

**Protecting creators:**

- Paid work = **verified** rows only (budget already reserved).
- Public X deliverables are already on X; private links are founder-visible — use external-link warnings (§4 submission security).
- **No founder refund** of leftover pool USDC — `POST /api/campaigns/refund` returns **410**. Unused escrow stays for creators until the pool completes or admins intervene on abuse.

**Pool ended with budget left:** Founder may **extend** only (`POST /api/campaigns/extend` or `POST /api/campaigns/expire-action` with `action: "extend"`). **`extraHours`:** 24, 48, or 72. **Max 2 extensions** per campaign (`founder_extend_count`). `GET /api/campaigns/launch-config` exposes `maxFounderEndExtensions` and `founderRefundsEnabled: false`.

**Lovable:** Remove refund CTAs. When timer ended + `remainingBudgetUsdc > 0`, show **Extend pool** with extensions remaining (`extensionsRemaining` on extend response). Copy: *“Approvals are automatic by RaidHive AI; verified creators are paid. Extensions only — no refunds.”*

### Founder — all campaigns + aggregates

`GET /api/founders/performance`  
Query (optional): `campaignId=<uuid>`

```json
{
  "ok": true,
  "campaigns": [
    {
      "campaignId": "uuid",
      "projectName": "string | null",
      "status": "awaiting_deposit | pending_admin_review | active | paused | hidden | expired | refund_queued | completed",
      "totalBudgetUsdc": 0,
      "remainingBudgetUsdc": 0,
      "spentBudgetUsdc": 0,
      "bountyRates": { "lore_alpha": 8, "meme_pack": 5 },
      "baseRates": { "lore_alpha": 8, "meme_pack": 5 },
      "rateList": [{ "categoryId": "lore_alpha", "label": "Lore & alpha", "usdcPerApproval": 8 }],
      "paidToCreatorsUsdc": 0,
      "paidToRaidersUsdc": 0,
      "endsAt": "ISO8601",
      "submissionsTotal": 0,
      "submissionsVerified": 0,
      "submissionsRejected": 0,
      "conversionRate": 0
    }
  ],
  "totals": {
    "campaigns": 0,
    "submissions": 0,
    "verified": 0,
    "rejected": 0
  }
}
```

### Founder — submissions for one owned campaign

`GET /api/campaigns/:campaignId/submissions`

```json
{
  "ok": true,
  "campaignId": "uuid",
  "submissions": [
    {
      "id": "uuid",
      "raider_id": "uuid",
      "action_type": "meme_pack | lore_alpha | short_video | beta_test | custom_task",
      "deliverable_url": "https://… | null — canonical",
      "deliverable_text": "string — canonical",
      "tweet_url": "deprecated mirror of deliverable_url (same value)",
      "tweet_text": "deprecated mirror of deliverable_text (same value)",
      "status": "verified | rejected",
      "earned_usdc": 0,
      "vests_at": "ISO8601 | null",
      "vested": false,
      "ai_reason": "string",
      "created_at": "ISO8601",
      "flagged_by_creator": false,
      "flag_reason": "string | null"
    }
  ]
}
```

### Founder — drafts & templates

| Method | Path | Response (success) |
|--------|------|-------------------|
| GET | `/api/campaigns/drafts` | `{ ok, drafts: [{ id, campaignId, draft, createdAt, updatedAt }] }` |
| GET | `/api/campaigns/drafts/:draftId` | `{ ok, draft: { id, campaign_id, draft, created_at, updated_at } }` |
| GET | `/api/campaigns/templates` | `{ templates: [{ id, name, draft }] }` |

### Raider — saved raids (embedded campaign fields)

`GET /api/raids/saved`

```json
{
  "ok": true,
  "saved": [
    {
      "campaignId": "uuid",
      "savedAt": "ISO8601",
      "campaign": {
        "id": "uuid",
        "status": "string",
        "project_name": "string",
        "brief": "string",
        "ticker_or_hashtag": "string",
        "target_username": "string | null",
        "target_tweet_id": "string | null",
        "min_followers": 0,
        "base_rates": {},
        "remaining_budget_usdc": 0,
        "ends_at": "ISO8601",
        "created_at": "ISO8601"
      }
    }
  ]
}
```

### Public activity feed (last 30 days)

`GET /api/activity/feed` — no auth. `{ ok, windowDays, items: [{ id, type, title, body, createdAt, campaignId?, amountUsdc? }] }`  
Types: `bounty_verified`, `campaign_activated`, `payout_paid` (no private user ids).

### Leaderboard

`GET /api/leaderboard?limit=25` — no auth. `{ ok, limit, entries: [{ rank, profileId, displayName, xUsername, totalEarnedUsdc, xBadgeType, raidHiveVerified, badges }] }`.

### Referrals (signed in)

`GET /api/referrals/me` — assigns a permanent **short** `referralCode` (8 chars) on first call; `{ ok, referralUserId, referralCode, referralLink, … }` (`referralLink` uses short code, not UUID).

`GET /api/referrals/resolve?ref=` — public; `ref` = short code **or** legacy user UUID → `{ ok, valid, referrerUserId }`.

`POST /api/referrals/attach` — body `{ "ref" | "referralCode" | "referrerUserId" }` where `ref`/code is **short code or UUID**; once per profile after signup.

### Creator rules acceptance (signed in)

`GET /api/account/creator-rules` — `{ ok, currentVersion, accepted, acceptedAt, version }`  
`POST /api/account/creator-rules` — body `{ "accepted": true, "version": "<currentVersion>" }`.

### Private notifications (signed in — last 30 days)

`GET /api/notifications`

```json
{
  "ok": true,
  "notifications": [
    {
      "id": "string",
      "type": "payout_queued | payout_paid | payout_rejected | bounty_verified | bounty_rejected | campaign_awaiting_deposit | campaign_pending_admin_review",
      "title": "string",
      "body": "string",
      "read": false,
      "createdAt": "ISO8601",
      "href": "string (optional)"
    }
  ],
  "unreadCount": 0
}
```

`GET|POST /api/notifications/preferences` — `bountyUpdates` (replaces `raidUpdates`), `payoutUpdates`, `campaignUpdates`, `email`, `push`, `marketing`.

### Public project page (no auth)

`GET /api/projects/:handle/reputation` — `handle` = slug or X username (lowercase, no `@`)

```json
{
  "ok": true,
  "handle": "string",
  "projectName": "string | null",
  "reputation": { "see section 3" },
  "campaigns": [
    {
      "campaignId": "uuid",
      "status": "string",
      "projectName": "string | null",
      "totalBudgetUsdc": 0,
      "remainingBudgetUsdc": 0,
      "endsAt": "ISO8601"
    }
  ]
}
```

Do not use `supabase.from("campaigns")` from the browser for browse/launch — use `browse` + `launch` above.

---

## 2. Wallet linking

There is **no** `POST /api/wallet/link`.

| Flow | Behavior |
|------|----------|
| **Profile payout wallet** | Authenticated user updates own `profiles.wallet_address` (Solana public base58). Unique across profiles → duplicate returns **409** `"That wallet is already linked to another profile"`. |
| **Eligibility** | `POST /api/eligibility/verify` checks wallet via checklist item `id: "wallet"`. |
| **Founder deposit** | Founder must **link payout wallet** on Creator Dashboard first. `verify-deposit` requires on-chain **sender = profiles.wallet_address** (blocks tx-hash front-running). |
| **Raider payout** | `POST /api/payouts/request` body: `{ "amountUsdc": number, "destinationWallet": "base58" }` → `{ ok, payoutRequestId, grossAmountUsdc, status: "queued" }`. Refunds require profile wallet or server returns `WALLET_REQUIRED`. |

Never store private keys in the client.

### Deposit verify (founder)

`POST /api/campaigns/verify-deposit`

```json
{
  "campaignId": "uuid",
  "deposit_tx_hash": "base58-signature",
  "revenue_tx_hash": "base58-signature (optional; must differ from deposit)"
}
```

Success:

```json
{
  "ok": true,
  "campaignId": "uuid",
  "status": "active",
  "escrowUsdc": 0,
  "platformFeeUsdc": 0,
  "boostFeeUsdc": 0,
  "remainingBudgetUsdc": 0,
  "depositTxHash": "string",
  "revenueTxHash": "string | null",
  "referralBonusUsdc": 0
}
```

Failure (**400**): `{ "error": "…", "recovery": { "stillAwaitingDeposit": true, "retryVerifyAllowed": true, "defaultVerifyMode": "single_signature", "hint": "…", "txCheckPath": "/api/campaigns/<id>/deposit/tx-check?signature=" } }`.

---

## 3. Founder / raider proof & verification flags

### Social flags (optional — not required for payout)

| Flag | Set by |
|------|--------|
| `x_followed` | Legacy flag (not set by current `verify-x`). Optional UI only — not a payout gate. |
| `tg_joined` | `POST /api/social/verify-telegram` — **requires** [Telegram Login Widget](https://core.telegram.org/widgets/login) `authData` (signed proof). Body: `{ "telegramUserId": "<id>", "authData": { "id", "first_name", "auth_date", "hash", … } }`. ID-only spoofing is rejected. Optional onboarding, not a payout gate. |

**Payout** (`POST /api/payouts/request`): requires linked **wallet**, sufficient **available USDC**, not banned, &lt; 3 strikes. No X follow or Telegram subscribe check.

### Crypto eligibility (raider)

`GET /api/eligibility/status`

```json
{
  "ok": true,
  "passed": true,
  "verificationStatus": "verified | rejected | pending | null",
  "isCryptoVerified": true,
  "accountAgeDays": 0,
  "followers": 0,
  "postsCount": 0,
  "lastCheckAt": "ISO8601 | null",
  "checklist": [
    {
      "id": "account_age | reach | activity | wallet",
      "passed": true,
      "message": "string",
      "current": 0,
      "required": 0
    }
  ]
}
```

`passed` === `isCryptoVerified === true` **and** `verificationStatus === "verified"`.

`POST /api/eligibility/verify` — body `{}`. Default **10-day** X re-check cooldown (`nextXCheckAt` on status/429). **`$RHIVE` on the linked profile wallet** (current on-chain balance at verify) only **shortens the wait** — never auto-pass: ≥$5 → 48h, ≥$10 → 24h, ≥$20 → no min gap but **max 3 checks per UTC day** per account. One wallet per RaidHive profile (unique index). Does **not** use X again for wallet-only finish. Timeline sample is **skipped** when age, reach, or lifetime posts already fail (1 X user lookup only). Response **`passed`** = full verified including wallet. Status includes `rhiveRecheck`, `rhiveRecheckTiers`; public tiers in `GET /api/rhive/config` → `eligibilityRecheck`.

`POST /api/eligibility/complete-wallet` — body `{}`, **no X API**. After X checklist passed but wallet was missing: user saves wallet on profile, then calls this to get `raidHiveVerified` without waiting 10 days.

`nextXTierRefreshAt` — X pay tier (`badgeMultiplier`) refreshes on bounty **submit** or payout **request** when stale (**25 days**), one user lookup only.

Requires `x_username` set before verify.

### Reputation (UI badges — includes social flags)

`GET /api/reputation/me` (auth) or `GET /api/reputation/:profileId`

```json
{
  "ok": true,
  "reputation": {
    "profileId": "uuid",
    "xUsername": "string | null",
    "displayName": "string | null",
    "raiderTier": "bronze | silver | gold",
    "strikes": 0,
    "badgeType": "gold | blue | grey | none",
    "xBadgeType": "gold | blue | grey | none",
    "raidHiveVerified": true,
    "badges": [{ "kind": "x", "variant": "blue" }, { "kind": "raidhive" }],
    "badgeMultiplier": 1,
    "xFollowers": 0,
    "totalEarnedUsdc": 0,
    "xFollowed": false,
    "tgJoined": false,
    "isBanned": false,
    "reputationScore": 0,
    "level": "standard | trusted | elite | restricted"
  }
}
```

**UI mapping:** Payout-ready → `reputation.xFollowed && reputation.tgJoined`. Crypto-verified raider → `reputation.raidHiveVerified` or `eligibility.passed`. Set `x_username` on own profile (allowed client update) before X verify or raid submit.

### Dual badges (X pay tier vs RaidHive verified)

| Field | Meaning |
|-------|---------|
| `xBadgeType` | `gold` \| `blue` \| `grey` \| `none` — X icon tier; drives **`badgeMultiplier`** pay only, not RaidHive approval |
| `badgeMultiplier` | `0.5` no X badge (`none`), `1.0` verified X (`blue`), `2.0` gold / org (`gold`, `grey`). Applied as `categoryRate × badgeMultiplier × rhiveMultiplier` (RHIVE optional) |
| `raidHiveVerified` | `true` after full eligibility (`verification_status === "verified"`) — show **RaidHive logo** seal |
| `badges` | Array to render: `{ kind: "x", variant: "blue" }` and/or `{ kind: "raidhive" }` |

**Display rules**

1. X tier + RaidHive verified → **two** icons (X tier + RaidHive logo).
2. RaidHive verified, `xBadgeType === "none"` → **only** RaidHive logo.
3. X tier only, not RaidHive verified → **only** X tier (no RaidHive logo).
4. Neither → no badges.

Do not conflate X OAuth or `verify-x` follow with `raidHiveVerified`. Eligibility `POST /api/eligibility/verify` sets the RaidHive seal.

Reputation and eligibility responses include `xBadgeType`, `raidHiveVerified`, and `badges` (legacy `badgeType` on reputation = `xBadgeType`).

**Anti-scrape handles (public vs you):** `GET /api/reputation/me` returns your **full** `xUsername` / `displayName`. Leaderboard, home bootstrap leaderboard, `GET /api/reputation/:profileId`, and `GET /api/projects/:handle/reputation` return **masked** handles (first 2–3 characters + asterisks, e.g. `joh*****`) and `xUsernameRedacted: true` when a handle exists. Do **not** reconstruct or link to X from masked values. Your own settings/social flows still return the full handle.

---

## 4. Bounty submit / resubmit (canonical)

**Preferred paths:** `POST /api/bounties/submit` · `POST /api/bounties/resubmit`  
**Aliases (same handler):** `POST /api/raids/submit` · `POST /api/raids/resubmit`

**Auth:** Bearer required. Before grading (403 if missing):

- `x_username` set
- **`verification_status === "verified"`** and **`is_crypto_verified === true`** (`POST /api/eligibility/verify`)
- **Creator rules** accepted for current version (`POST /api/account/creator-rules`)
- Campaign **`minFollowers`**: profile `x_followers` must meet or exceed (when &gt; 0)

One active submission per campaign; **resubmit** replaces a **rejected** row only (same gates).

**Category list:** `GET /api/bounties/categories` → `{ ok, categories: [{ id, label, mayUseXPost, urlOptional, minUsdcPerApproval, defaultUsdcPerApproval }] }`.

**Request body (canonical — always send on submit):**

```json
{
  "campaignId": "uuid",
  "bountyCategory": "meme_pack | lore_alpha | short_video | beta_test | custom_task",
  "deliverableText": "string, min 40 chars — your work / summary for AI grading",
  "deliverableUrl": "optional https URL — required unless category urlOptional is true"
}
```

**Founder list `GET /api/campaigns/:campaignId/submissions`** returns **Supabase snake_case** rows: prefer **`deliverable_text` / `deliverable_url`**; **`tweet_text` / `tweet_url`** are legacy mirrors (duplicate values). UI may read both for older rows.

Rules:

- `bountyCategory` must be **funded** on the campaign (`campaign.bountyRates[category] > 0`).
- `deliverableUrl`: **https** only. If it is an **X status URL**, category must have `mayUseXPost` (not `beta_test` when campaign `requiresXPost`).
- `urlOptional: true` → `beta_test`, `custom_task` may omit URL (text-only).
- **Submit:** use **`deliverableText` / `deliverableUrl`** (camelCase). Legacy **`tweetUrl` / `tweetText` / `actionType`** are still accepted as aliases on POST but **do not use in new UI** (engagement types `repost`/`follow` are invalid).

### Submission security (founders + platform)

**How work is delivered:** RaidHive bounties do **not** accept raw file uploads on `POST /api/bounties/submit`. Creators send **text** (`deliverableText`) and an optional **`https://` link** (`deliverableUrl`) to work hosted elsewhere (X, video host, Drive, Figma, etc.). Some categories allow **text-only** (`beta_test`, `custom_task` when `urlOptional`).

**What the backend stores:** Strings in Postgres (`deliverable_text`, `deliverable_url`) — not executable attachments on Render.

**What the backend fetches:** Only **public X status URLs** are fetched server-side (oEmbed + X API) to verify the post and grade text. Other `deliverableUrl` values are **not** downloaded by the API; they are passed to AI grading as a reference string only.

**Founder dashboard UX (Lovable — required):**

- List submissions as **text + external link**; open links with **`target="_blank"`** + `rel="noopener noreferrer"`.
- Show a one-line warning: *“Creator-provided links open third-party sites. Open only if you trust the source.”*
- Do **not** embed arbitrary submission URLs in iframes or inline previews.
- Keep using **flag submission** (`flagged_by_creator` / existing founder flows) for abuse.

**Separate upload surface:** Homepage **ad banner** images use Supabase Storage → `imageUrl` on ad book — not bounty submit. Restrict storage bucket writes (auth, size, image MIME) in Supabase.

**If product later adds “upload file to RaidHive”:** Treat as a new feature — type allowlist, size caps, private bucket, signed founder-only URLs, optional malware scan — not part of current bounty API.

**Grading details for founders:** See **`docs/FOUNDER_AI_GRADING.md`** (how `gpt-4o-mini` uses rubric/brief, what “best” means, value-for-money Lovable UI).

Success (verified):

```json
{
  "ok": true,
  "submission": {
    "id": "uuid",
    "status": "verified",
    "earnedUsdc": 0,
    "vestsAt": "ISO8601",
    "bountyCategory": "lore_alpha",
    "categoryLabel": "Lore & alpha"
  },
  "grade": { "approved": true, "reason": "…" }
}
```

Rejected (still **201** — saved as `rejected`, raider may **resubmit** while pool active):

```json
{
  "ok": true,
  "submission": { "id", "status": "rejected", "ai_reason", "earned_usdc" },
  "grade": { "approved": false, "reason": "…" }
}
```

**Raider history** `GET /api/raids/history` returns camelCase: `bountyCategory`, `categoryLabel`, `deliverableUrl` (not `actionType` / `tweetUrl`).

---

## 5. Client implementation checklist

- [ ] Single `apiFetch` → `VITE_API_URL` + Bearer
- [ ] Campaign/history via endpoints in §1 — not Supabase table reads
- [ ] Wallet via profile `wallet_address` + §2 payouts/deposit
- [ ] Show flags from §3 (`reputation` + `eligibility` + social verify POSTs)
- [ ] Bounty submit: text + https link only — founder submission list follows §4 submission security (external links, no iframe)
- [ ] Launch form: `GET /api/campaigns/launch-config` for duration; optional `promoTicker`, `projectUrl` on launch; founder rubric guidance per `FOUNDER_AI_GRADING.md`
- [ ] Ad book: optional `promoXUrl` when Telegram channel boost selected
- [ ] CORS already allows `raidhive.xyz`, `raidhive.lovable.app`, and configured Lovable preview origins

**Discovery:** `GET /api` → `{ ok, service: "raidhive-backend", cors, routes }`.