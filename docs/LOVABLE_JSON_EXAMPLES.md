# RaidHive Render API — example JSON shapes (non-sensitive)

**Base URL:** `https://rb-d5yp.onrender.com`  
**Auth:** `Authorization: Bearer <supabase_access_token>` on all routes below except where noted.  
**Errors:** `{ "error": "human-readable message" }`

---

## GET /api/raids/history?limit=50

```json
{
  "ok": true,
  "history": [
    {
      "submissionId": "550e8400-e29b-41d4-a716-446655440001",
      "campaignId": "550e8400-e29b-41d4-a716-446655440002",
      "bountyCategory": "lore_alpha",
      "categoryLabel": "Lore & alpha",
      "deliverableUrl": "https://x.com/someuser/status/1234567890",
      "status": "verified",
      "earnedUsdc": 1.25,
      "vestsAt": "2026-11-27T22:00:00.000Z",
      "vested": false,
      "aiReason": "Reply matched campaign brief.",
      "createdAt": "2026-11-27T19:00:00.000Z",
      "campaign": {
        "id": "550e8400-e29b-41d4-a716-446655440002",
        "project_name": "Example Project",
        "project_handle": "example-project",
        "status": "active",
        "ends_at": "2026-11-30T12:00:00.000Z"
      }
    }
  ]
}
```

- `bountyCategory`: `meme_pack` | `lore_alpha` | `short_video` | `beta_test` | `custom_task`
- `status`: `verified` | `rejected`
- `campaign`: object or `null`

Empty:

```json
{ "ok": true, "history": [] }
```

---

## GET /api/payouts/receipts?limit=50

```json
{
  "ok": true,
  "receipts": [
    {
      "kind": "payout",
      "id": "660e8400-e29b-41d4-a716-446655440001",
      "requestType": "raider_payout",
      "status": "paid",
      "grossAmountUsdc": 25.0,
      "netAmountUsdc": 24.85,
      "gasFeeUsdc": 0.15,
      "destinationWallet": "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuZZosRA",
      "txHash": "5VERv8NMvzbJMEkVzxHfX9ExampleSignatureOnly",
      "campaignId": null,
      "createdAt": "2026-11-28T08:00:00.000Z",
      "processedAt": "2026-11-28T09:30:00.000Z"
    },
    {
      "kind": "payout",
      "id": "660e8400-e29b-41d4-a716-446655440002",
      "requestType": "campaign_refund",
      "status": "queued",
      "grossAmountUsdc": 100.0,
      "netAmountUsdc": 99.85,
      "gasFeeUsdc": 0.15,
      "destinationWallet": "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuZZosRA",
      "txHash": null,
      "campaignId": "550e8400-e29b-41d4-a716-446655440010",
      "createdAt": "2026-11-27T15:00:00.000Z",
      "processedAt": null
    },
    {
      "kind": "campaign_deposit",
      "id": "550e8400-e29b-41d4-a716-446655440010",
      "campaignId": "550e8400-e29b-41d4-a716-446655440010",
      "projectName": "Example Project",
      "status": "active",
      "totalBudgetUsdc": 500.0,
      "txHash": "4VERv8NMvzbJMEkVzxHfX9ExampleSignatureOnly",
      "createdAt": "2026-11-25T12:00:00.000Z",
      "processedAt": null
    }
  ]
}
```

- `kind`: `payout` | `campaign_deposit`
- `requestType` (payout only): `raider_payout` | `campaign_refund`
- `status`: `queued` | `paid` | `rejected`

---

## GET /api/founders/flags

Founder / payout gates (no eligibility step):

**Pending example:**

```json
{
  "ok": true,
  "status": "pending",
  "flags": {
    "xUsernameSet": true,
    "xFollowed": true,
    "tgJoined": false,
    "walletLinked": false,
    "payoutGatesComplete": false,
    "canRequestPayout": false
  },
  "pending": ["link_wallet"],
  "campaignsAwaitingDeposit": 1
}
```

**Complete example:**

```json
{
  "ok": true,
  "status": "complete",
  "flags": {
    "xUsernameSet": true,
    "xFollowed": true,
    "tgJoined": true,
    "walletLinked": true,
    "payoutGatesComplete": true,
    "canRequestPayout": true
  },
  "pending": [],
  "campaignsAwaitingDeposit": 0
}
```

`pending` item codes: `set_x_username` | `link_wallet` (payout does not require X follow or Telegram)

---

## GET /api/account/verification

Signed-in onboarding (includes raider eligibility):

**Pending example:**

```json
{
  "ok": true,
  "status": "pending",
  "flags": {
    "xUsernameSet": true,
    "xFollowed": true,
    "tgJoined": true,
    "walletLinked": true,
    "verificationStatus": "rejected",
    "isCryptoVerified": false,
    "eligibilityPassed": false,
    "socialGatesComplete": true,
    "payoutGatesComplete": true
  },
  "pending": ["complete_eligibility"],
  "lastEligibilityCheckAt": "2026-11-27T18:00:00.000Z"
}
```

**Complete example:**

```json
{
  "ok": true,
  "status": "complete",
  "flags": {
    "xUsernameSet": true,
    "xFollowed": true,
    "tgJoined": true,
    "walletLinked": true,
    "verificationStatus": "verified",
    "isCryptoVerified": true,
    "eligibilityPassed": true,
    "socialGatesComplete": true,
    "payoutGatesComplete": true
  },
  "pending": [],
  "lastEligibilityCheckAt": "2026-11-27T18:00:00.000Z"
}
```

`pending` codes: `set_x_username` | `link_wallet` | `complete_eligibility`

**Fix actions:**

| pending code | Action |
|--------------|--------|
| `set_x_username` | Update profile `x_username` (client) |
| `link_wallet` | Update profile `wallet_address` (required for payout) |
| `complete_eligibility` | `POST /api/eligibility/verify` `{}` |

Optional (not payout gates): `POST /api/social/verify-x` `{}`, `POST /api/social/verify-telegram` with Login Widget proof:

```json
{
  "telegramUserId": "123456789",
  "authData": {
    "id": 123456789,
    "first_name": "Alice",
    "auth_date": 1733923200,
    "hash": "…from widget…"
  }
}
```

Use **`GET /api/founders/flags`** for founder-only UI (skip `complete_eligibility`).  
Use **`GET /api/account/verification`** for raider onboarding.

---

## POST /api/bounties/submit (and POST /api/bounties/resubmit)

Same body; resubmit only when prior submission is `rejected`. Aliases: `/api/raids/submit`, `/api/raids/resubmit`.

```json
{
  "campaignId": "550e8400-e29b-41d4-a716-446655440002",
  "bountyCategory": "meme_pack",
  "deliverableText": "Three original memes about the project lore with captions explaining each joke and how it ties to the brief.",
  "deliverableUrl": "https://drive.google.com/file/d/example/view"
}
```

Optional X proof (when `mayUseXPost` on category): `deliverableUrl` = public `https://x.com/.../status/...` plus `deliverableText` summary.

---

## Related (browse + launch)

**GET /api/campaigns/browse** — no auth.

```json
{
  "ok": true,
  "campaigns": [
    {
      "campaignId": "550e8400-e29b-41d4-a716-446655440002",
      "status": "active",
      "projectName": "Example Project",
      "projectHandle": "example-project",
      "projectBrief": "Explain our token narrative",
      "deliverableRequirements": "Original thread or meme pack; no engagement farming",
      "requiresXPost": false,
      "minFollowers": 150,
      "bountyRates": { "lore_alpha": 8, "meme_pack": 5 },
      "baseRates": { "lore_alpha": 8, "meme_pack": 5 },
      "remainingBudgetUsdc": 420.5,
      "totalBudgetUsdc": 500.0,
      "endsAt": "2026-11-30T12:00:00.000Z",
      "createdAt": "2026-11-25T12:00:00.000Z"
    }
  ]
}
```

**POST /api/campaigns/launch** — then **`POST /api/campaigns/verify-deposit`** for funding.