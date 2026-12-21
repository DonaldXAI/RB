# Cherry mini-app contract (RaidHive API)

Backend Part A for embedding `https://www.raidhive.xyz` inside Cherry.
Frontend Part B (DonaldXAI/raidhive) exchanges the launch token once and keeps the returned Supabase session in memory as `Authorization: Bearer <access_token>`.

## Endpoint

`POST https://rb-d5yp.onrender.com/api/auth/cherry`

| Item | Value |
|------|--------|
| Auth | `Authorization: Bearer <Cherry launch token>` |
| Cookies / Referer | Not used |
| Body | Empty / ignored |
| Success | `200` + session shape below |
| Bad / expired / wrong app / bad sig / wrong issuer | `401` `{ "error": "<LaunchTokenError code>" }` |
| JWKS unreachable | `503` `{ "error": "JWKS_UNAVAILABLE" }` |
| `CHERRY_APP_ID` unset | `503` |

Launch tokens are never logged or stored. Exchange once at startup (tokens live ~5 minutes).

## Success response (exact Part B shape)

```json
{
  "ok": true,
  "session": {
    "access_token": "<supabase jwt>",
    "refresh_token": "<supabase refresh>",
    "expires_at": 1710000000
  },
  "profileId": "<uuid>",
  "xLinked": false
}
```

| Field | Meaning |
|-------|---------|
| `session.access_token` | Supabase access token — send on later API calls as `Authorization: Bearer …` |
| `session.refresh_token` | Supabase refresh token |
| `session.expires_at` | Unix seconds |
| `profileId` | `profiles.id` (same as `auth.users.id`) |
| `xLinked` | `true` when `profiles.x_username` is set |

Identity key: verified `cherry_id ?? sub` stored on `profiles.cherry_id`. Same person → same profile
when Cherry consistently sends the same preferred key.
Profiles are never resolved or rebound by matching a transferable wallet (`sub` / `wallet_address`)
to another row — that would allow session takeover.

## Env

| Var | Notes |
|-----|--------|
| `CHERRY_APP_ID` | Mini-app id from the Cherry portal (`1551a6fe-7db1-48bc-99cf-e97749eef78e`). Only new secret for Part A. |

## SQL

1. Run once: `supabase/migrations/20261217_profiles_cherry_id.sql` (idempotent; also pointed
from `sql/profiles_cherry_id.sql`). Adds nullable unique `profiles.cherry_id`,
installs `profiles_block_cherry_id_client_update` (FORBIDDEN on client `cherry_id` changes),
and `REVOKE UPDATE (cherry_id)` from `anon`/`authenticated`. Only service_role may set it.
2. Then run once: `supabase/migrations/20261218_cherry_bio_code.sql` (idempotent; also pointed
from `sql/SUPABASE_PASTE_cherry_bio_code.sql`). Creates `cherry_eligibility` and
`cherry_x_profile_reviews` and the related submission columns needed by `/api/eligibility/cherry*`.
Do not run the zip Neon script.

## CORS

No new origins. Page origin stays `https://www.raidhive.xyz` (plus existing production allowlist).
`Authorization` is already in `Access-Control-Allow-Headers` (`src/corsPolicy.ts`).

## Cherry without X — capabilities

| Capability | Without X linked (`xLinked: false`) |
|------------|-------------------------------------|
| Browse campaigns / callers / home | Yes (same as anonymous + signed-in reads) |
| Signed-in API (`requireUser`) | Yes — Supabase session from Cherry |
| Link payout wallet | Yes — from verified Cherry claims on first auth if empty, or `POST /api/account/wallet` |
| Eligibility / RaidHive verified seal | Cherry accounts use `/api/eligibility/cherry*` (bio-code X proof). They do **not** use the main-site X OAuth eligibility routes. Cherry does **not** auto-pass. |
| X follow / username gates for features that need them | After the X profile is proven, `profiles.x_username` is stored the same way as on the main site |
| Payouts | Still need linked wallet + existing payout gates (not weakened) |

Wallet: set only from **verified** launch-token claims (`payment_wallet ?? sub`). Existing linked wallet is not overwritten. One-wallet exclusivity remains **409**.

## Client flow (Part B)

1. Inside Cherry (`strict`): init SDK → `POST /api/auth/cherry` with launch token once.
2. Store returned `session` in memory; use `session.access_token` as Bearer.
3. Hide Sign in with X and wallet-connect; use `CherryWalletAdapter` only.
4. Outside Cherry: unchanged (Supabase X OAuth).
