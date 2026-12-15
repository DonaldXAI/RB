# Callers API (`/api/callers/*`)

Module requires `RHIVE_MINT_ADDRESS` + `RHIVE_CALLER_BOND_ESCROW_WALLET` (see `GET /config` → `enabled`).

## Public read

| Method | Path | Auth | Notes |
|--------|------|------|--------|
| GET | `/config` | — | Mint, bond escrow, delays, Jupiter URL |
| GET | `/leaderboard` | Optional Bearer | `period` (`30m`, `1h`, `4h`, `12h`, `24h`, `7d`, `30d`, `all`), `verified`, `rhiveVerified`, `platform`, `q` |
| GET | `/feed` | Optional Bearer | `verified`, `rhiveVerified`, `confluence` (Alpha Pro only) |
| GET | `/by-handle/:handle` | Optional Bearer | Caller profile + published calls |

**Alpha Pro:** Bearer session + linked profile wallet with on-chain $RHIVE ≥ `RHIVE_CALLER_ALPHA_MIN_TOKENS` (default 250k). Checked server-side (not `?wallet=`).

**Feed lock:** Non–Alpha Pro see recent calls with `feedLocked: true` (token CA / MC hidden) for `RHIVE_CALLER_FEED_DELAY_MINUTES` (default 60).

## Authenticated user

| Method | Path | Body |
|--------|------|------|
| GET | `/access` | — | `alphaPro`, `tokenBalance` for linked wallet |
| POST | `/calls` | See below | Submit call (bond required) |
| POST | `/claim` | `{ "handle": "kolhandle" }` | Link caller row to your profile (identity badge) |
| POST | `/reports` | `{ "callId", "reason" }` | Report a published call |

### `POST /calls` (submit)

Rate limit: 12/hour/IP. Max 5 submissions per profile per UTC day.

```json
{
  "handle": "kolhandle",
  "platform": "x",
  "token_ca": "<solana mint>",
  "post_url": "https://x.com/.../status/...",
  "called_at": "2025-12-15T12:00:00.000Z",
  "bond_tx_signature": "<spl transfer tx to bond escrow>"
}
```

- Bond: send `RHIVE_CALLER_SUBMIT_BOND_TOKENS` (default 2,500) $RHIVE from **linked profile wallet** to `bondEscrowWallet` from `/config`. Tx signature must be unused.
- **Auto-publish** if `platform` is `x` and normalized `profiles.x_username` matches `handle`; else `moderationStatus: "pending"` and admin Telegram alert.
- When auto-published and escrow signer is configured, bond is returned immediately (`bondReturned: true`).

## Admin (SIWS `x-admin-*` headers)

Mounted under `/api/admin/callers` after `requireAdmin`.

| Method | Path |
|--------|------|
| GET | `/calls/pending` |
| POST | `/calls/:callId/approve` |
| POST | `/calls/:callId/reject` | `{ "reason": "spam" \| "scam" \| "wrong_ca" \| "impersonation" \| "other" }` |

Reject: optional bond forfeit (50% revenue / 50% return) when `RHIVE_CALLER_BOND_ESCROW_SIGNER` is set.

Cron: caller price tracking runs with maintenance (see `callerPriceCron`).

## Launch seed (pre-populate leaderboard)

1. Put `callers.csv` + `calls_entries_only.csv` in `data/callers-launch/` (gitignored).
2. `npm run import:callers-launch` — writes `sql/callers_launch_seed.sql` (DexScreener entry MC + quality flags).
3. Run that SQL **once** in Supabase SQL Editor (`CALLERS_SHOW_DEMO=false` on Render).
4. Verify: `GET /api/callers/leaderboard` and `/feed`.

Rows use `is_demo = false`, `moderation_status = published`, `bond_status = returned` (no on-chain bond). Re-running SQL skips duplicate `post_url`. Render cron updates MC / wins for `tracking` rows.

**Post-seed fix (once):** `sql/callers_launch_data_fixup.sql`, then after MC bugfix deploy: `sql/callers_launch_data_fixup_v2.sql` + reconcile.  
**Stats fix (once):** `sql/callers_stats_refresh_v2.sql` (high-risk % on all published calls).  
**Price reconcile:** cron every 5m (90-day window) or `POST /api/admin/callers/reconcile-prices` (SIWS) / `npm run reconcile:caller-prices` locally.

Public caller fields: `claimed`, `listingSource` (`tracked` | `claimed`), `profileLabel` (unclaimed copy), `avatarUrl` (stored or `unavatar.io/x/{handle}`). Unclaimed bios are not exposed.

`GET /config` also returns `minQualityCallsForRank` (default **2** quality-passed calls before a caller gets a leaderboard rank).

Each call includes `winEligibleSince` (when peak first reached 2× entry) and `winAudit`: `{ requiredPeakMultiple, sustainMinutes, peakMultiple, peakMeetsThreshold, sustainedForWin, mcSeriesPublic: false, note }`. **V1 does not store minute-by-minute MC**; sustain is evaluated at reconcile/cron (see `winSustainMinutes`).

Dex MC uses the **highest-liquidity pool where the mint is the base token** (not quote).