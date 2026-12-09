# RaidHive compliance deploy checklist

## Empty platform (no users yet)

Run **`sql/greenfield_reset.sql`** only — see **`docs/GREENFIELD_SETUP.md`**.

## Do NOT wipe the whole database if you have real users

- **Production (existing Supabase project):** run the SQL files below **in order** in the SQL Editor. Do **not** delete `schema.sql` and re-run from scratch unless you are intentionally destroying all data.
- **Brand-new empty Supabase project:** run `schema.sql` once, then run every file in **SQL run order** below, then seed env on Render.

## SQL run order (Supabase → SQL Editor)

Run each file **once**, top to bottom:

| # | File | Purpose |
|---|------|---------|
| 1 | `sql/profiles_eligibility_badge.sql` | Eligibility columns (if not already applied) |
| 2 | `sql/fix_profiles_trigger_service_role.sql` | Service role profile updates |
| 3 | `sql/profiles_rhive_tier.sql` | $RHIVE opt-in tier cache |
| 4 | `sql/ad_banner_three_visible.sql` | Ads 3+3 (if not already applied) |
| 5 | `sql/campaign_telegram_broadcasts.sql` | Telegram idempotency columns |
| 6 | `sql/rhive_buyback_receipts.sql` | Weekly buyback receipts |
| 7 | **`sql/bounty_compliance_overhaul.sql`** | Bounty columns, **remaps legacy submission action types**, payout RPCs (no social gates) |
| 7b | **`sql/remove_payout_social_gates.sql`** | Re-run if payouts still demand Telegram/X follow |
| 8 | `sql/expire_legacy_engagement_campaigns.sql` | Pause old engagement campaigns (only if legacy raid rows exist) |
| 9 | **`sql/campaign_admin_compliance_review.sql`** | `pending_admin_review` status + admin approval columns |

Set `CAMPAIGN_ADMIN_REVIEW_MIN_USDC` on Render (default **500**). Pools at/above that require `POST /api/admin/campaigns/compliance-review` before deposit.

**Compliance (backend):** disclosure enforced only on public X submissions; brief regex + **fail-closed** AI on launch; admin re-scans high-value campaigns on approve.

If #7 failed before: re-run the updated file — it drops the old `action_type` check, migrates `follow`/`repost`/… rows, then adds the bounty check.

Optional hardening (if not already run): `sql/security_rls_hardening.sql`

## Render environment

Remove **TWITTERAPI_IO_KEY** entirely (no longer used).

Required:

| Variable | Notes |
|----------|--------|
| `X_API_BEARER_TOKEN` | X Developer Portal → Project → App → **Bearer Token** |
| `HELIUS_API_KEY` | Solana RPC |
| `SUPABASE_*` | Unchanged |
| `OPENAI_API_KEY` | Grading + compliance guard |
| `TELEGRAM_*` | Channel + bot |
| `ESCROW_WALLET_ADDRESS` / `REVENUE_WALLET_ADDRESS` | Unchanged |
| `FRONTEND_ORIGIN` | `https://raidhive.xyz` |
| `RHIVE_MINT_ADDRESS` | When token is live |

## Deploy backend

```bash
cd raidhive-backend
git push origin main   # Render auto-deploy
```

Verify:

```bash
curl -s https://YOUR-RENDER-URL/api/bounties/categories
curl -s https://YOUR-RENDER-URL/health
```

## X Developer Portal

- Use **read-only** app permissions needed for: user lookup, user tweet timeline, tweet by id (for voluntary post text).
- Do **not** enable write permissions (post/follow/DM) on the RaidHive backend app.
- Accept Developer Agreement / display requirements for any X content shown in the app.

## After deploy

1. Lovable: bounty UI + Terms (see chat prompts).
2. Test founder launch with `complianceAcknowledged: true`.
3. Test creator submit with `product_testing_feedback` (no X URL).
4. Confirm **TWITTERAPI_IO** subscription can be **cancelled**.