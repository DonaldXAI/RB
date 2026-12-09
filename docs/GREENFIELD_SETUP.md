# Empty platform — clean database

You are not deleting the **wrong** thing if rows are gone but **tables/columns** remain. Supabase always shows table structure; an empty product means **0 rows**, not “no tables.”

## One-time wipe (you have no real users)

1. Supabase → **SQL Editor** → paste and run **`sql/greenfield_reset.sql`**
2. Optionally run **`sql/bounty_compliance_overhaul.sql`** again (payout RPCs + `action_type` check).
3. Table Editor: `campaigns`, `submissions`, `profiles` should show **no rows**.

That script:

- Truncates all RaidHive data tables  
- Deletes **auth.users** (test signups)  
- Drops **`target_tweet_id`**, **`target_tweet_url`**, **`target_username`** (legacy raids)

It does **not** remove tables like `payout_requests` or `ad_banner_bookings` — you need those when you launch.

## Brand-new Supabase project (never ran SQL before)

Run once, in order:

1. `schema.sql` (bounty-first; no raid target columns)  
2. `sql/lovable_api_tables.sql`  
3. `sql/profiles_eligibility_badge.sql`  
4. `sql/fix_profiles_trigger_service_role.sql`  
5. `sql/profiles_rhive_tier.sql`  
6. `sql/ad_banner_three_visible.sql`  
7. `sql/rhive_buyback_receipts.sql`  
8. `sql/campaign_admin_compliance_review.sql`  
9. `sql/security_rls_hardening.sql` (recommended)

Skip `expire_legacy_engagement_campaigns.sql` — nothing to expire.

## Columns you will still see (in use)

| Column | Why it stays |
|--------|----------------|
| `submissions.tweet_url` / `tweet_text` | RPC + API still write proof text here (may be empty for in-app bounties). Prefer reading `deliverable_*` in new UI. |
| `campaigns.brief` | Legacy alias; new launches also set `project_brief`. |
| `campaigns.base_rates` | JSON of **bounty category → USDC** (name kept for compatibility). |
| `profiles.x_followed` / `tg_joined` | Optional profile flags only; **payouts require a linked wallet** (plus balance, not banned, &lt; 3 strikes). |

## You do **not** need

- `sql/expire_legacy_engagement_campaigns.sql` on an empty DB  
- Re-running old raid migrations after `greenfield_reset.sql`