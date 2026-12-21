# Supabase SQL run order

Run each script in the **SQL Editor** (one paste per file). Paths are under `raidhive-backend/`.

---

## A) Empty platform (no real users) — wipe then align schema

1. `sql/greenfield_reset.sql` — delete all rows + test auth users + drop raid columns  
2. `sql/lovable_api_tables.sql` — if `campaign_drafts` / `project_name` missing  
3. `sql/profiles_eligibility_badge.sql`  
4. `sql/fix_profiles_trigger_service_role.sql`  
5. `sql/profiles_rhive_tier.sql`  
5b. `sql/profiles_referral_code.sql` — short `?ref=` codes (`referral_code` on profiles)  
6. `sql/ad_banner_three_visible.sql`  
6b. `sql/ad_banner_addons.sql` — banner reach add-ons (Telegram / X)  
6c. `sql/ad_banner_scheduling.sql` — UTC day picker (3 starts/day, 7-day window)  
6d. `sql/ad_banner_scheduled_status.sql` — `scheduled` status for future paid banners  
7. `sql/campaign_telegram_broadcasts.sql`  
7b. `sql/campaign_promo_ticker.sql` — optional founder `promo_ticker` on campaigns (Telegram bounty posts)  
8. `sql/rhive_buyback_receipts.sql`  
9. `sql/bounty_compliance_overhaul.sql` — bounty model + submission types + payout RPCs (no social gates)  
10. `sql/bounty_web3_categories.sql` — meme/web3 category ids (`meme_pack`, `lore_alpha`, …)  
11. `sql/campaign_admin_compliance_review.sql` — `pending_admin_review` + admin columns  
12. `sql/drop_legacy_raid_columns.sql` — drop raid-era **columns** (not tables)  
11. `sql/security_rls_hardening.sql` — recommended  

**Skip:** `expire_legacy_engagement_campaigns.sql`  
**Optional:** `sql/remove_payout_social_gates.sql` only if step 9 is an **old** copy that still had Telegram payout gates.

---

## B) Brand-new Supabase project (no tables yet)

1. `schema.sql` — full base schema (root of repo, not in `sql/`)  
2. Steps 2–11 from **section A** (skip `greenfield_reset.sql`).

---

## C) Existing project (tables already exist, keeping data)

Run **once**, in order (skip any you know you already applied):

| Step | File |
|------|------|
| 1 | `sql/profiles_eligibility_badge.sql` |
| 2 | `sql/fix_profiles_trigger_service_role.sql` |
| 3 | `sql/profiles_rhive_tier.sql` |
| 4 | `sql/lovable_api_tables.sql` |
| 5 | `sql/ad_banner_three_visible.sql` |
| 5b | `sql/ad_banner_addons.sql` |
| 5c | `sql/ad_banner_scheduling.sql` |
| 5d | `sql/ad_banner_scheduled_status.sql` |
| 5e | `sql/ad_banner_rls_fixup.sql` — if Lovable left public read/insert policies or Security Advisor flags ad RPCs |
| 6 | `sql/campaign_telegram_broadcasts.sql` |
| 6b | `sql/campaign_promo_ticker.sql` |
| 6c | `sql/badge_multiplier_pay_tiers.sql` — 0.5x / 1.0x / 2.0x X pay tiers + backfill |
| 6d | **`sql/early_adopters_module.sql`** — Early Adopters tables + RLS + beta payout RPC |
| 6d-patch | **`sql/patch_early_adopters_used_transactions_purpose.sql`** — only if 6d ran before `ea_beta_balance` purpose existed |
| 6d-rls | **`sql/early_adopters_rls_explicit_deny.sql`** — explicit deny policies on all `ea_*` tables (recommended) |
| 7 | `sql/rhive_buyback_receipts.sql` |
| 7b | `sql/rhive_utility_extensions.sql` — EA priority columns, ad/campaign queue priority, `user_security_events` |
| 7c | `sql/telegram_support_bot.sql` — support tickets + bot session state |
| 7d | **`sql/callers_v1_hardening.sql`** — verified caller leaderboard + `used_transactions.purpose` includes `caller_bond` (replaces draft `callers_leaderboard.sql`) |
| 7e | **`supabase/migrations/20261217_profiles_cherry_id.sql`** (see also `sql/profiles_cherry_id.sql` pointer) — nullable unique `profiles.cherry_id` for Cherry auth; locks column to service_role (trigger + REVOKE UPDATE) |
| 7f | **`supabase/migrations/20261218_cherry_bio_code.sql`** — cumulative Cherry bio-code / eligibility schema (idempotent). Includes `cherry_eligibility`, `cherry_x_profile_reviews`, and related submission columns. `sql/SUPABASE_PASTE_cherry_bio_code.sql` points at this file. Run the migration once on the live Supabase project after 7e. |

### Callers launch data (run in order; **v7 last**)

| Step | File |
|------|------|
| C1 | `sql/callers_launch_seed.sql` — once |
| C2 | **Skip** `sql/callers_untracked_v5.sql` (marks sub-$5k untracked; rank ≥ 3). Use v7 only. |
| C3 | **Do not run** `sql/callers_launch_data_fixup_v2.sql` ($1 reset). If already run: `sql/callers_launch_undo_dollar_reset.sql` |
| C4 | **Do not run** `sql/callers_pumpc_mint_fixup.sql`. If already run: `sql/callers_pumpc_mint_restore.sql` |
| C4b | Optional: `sql/callers_token_labels_from_scrape.sql` if WONDER/67/Clanker labels were overwritten in DB |
| C5 | `sql/callers_chart_backfill_attempted_v8.sql` — column `chart_backfill_attempted_at` (before new backend deploy) |
| C6 | **Do not re-run** `sql/callers_rank_and_restore_v3.sql` / `v4` / `v5` after v7 |
| C7 | **`sql/callers_industry_rules_v7.sql`** among caller stats migrations |
| C8 | **`sql/callers_alpha_score_v9.sql` — after v7** (softer alpha penalties + refresh stats) |
| C9 | **`sql/callers_chart_backfill_reset_flat_v10.sql`** — clear mistaken `chart_backfill_attempted_at` on flat peaks (then deploy backend + repair pass) |
| C10 | **`sql/callers_luci_flat_peak_v11.sql`** — optional one-shot if LUCI fake peaks already stored (fixed8 code no longer reverses it) |
| C11 | **`sql/callers_rank_tiebreak_cooldown_v12.sql`** — fixed8: DB rank tie-break = API order, chart cooldown column comment, one PUMPC re-chart |
| C12 | **`sql/callers_spot_provenance_pumpc_v13.sql`** — fixed9: `spot_mc_*` columns, clear stale current/pairs on unpriced calls, PUMPC re-chart. Run BEFORE deploying fixed9 |
| C13 | **`sql/callers_no_birdeye_spot_sources_v14.sql`** — no-birdeye: allow `spot_mc_source = 'jupiter'` (and `geckoterminal`), keeps `birdeye` for old rows. Run before/with the no-birdeye deploy. Does not touch prices |
| C12b | `sql/callers_pumpc_unverified_entry_v13b.sql` — fixed9 OPTIONAL: only if PUMPC still shows entry 22734 after the targeted repair (Birdeye returned no OHLCV) |
| C7 last note | For a **new** callers stats chain on one DB: run **v7**, then **v9** (v9 is the last caller stats migration). |
| 8 | **`sql/bounty_compliance_overhaul.sql`** |
| 9 | **`sql/campaign_admin_compliance_review.sql`** |
| 10 | `sql/remove_payout_social_gates.sql` — only if payouts still error on Telegram/X follow |
| 11 | `sql/expire_legacy_engagement_campaigns.sql` — only if old raid campaigns exist |
| 12 | `sql/security_rls_hardening.sql` |

---

## RLS only (Row Level Security)

Run **after** `profiles_rhive_tier.sql` (or re-run `profiles_rhive_tier.sql` after step 1 if RHIVE columns already exist):

| Step | File |
|------|------|
| 1 | **`sql/security_rls_hardening.sql`** — enable RLS, revoke client grants, profile policies, lock money RPCs |
| 2 | **`sql/security_rls_explicit_deny.sql`** — explicit deny policies (silences Supabase “RLS enabled, no policy”) |
| 3 | `sql/security_revoke_profile_trigger_execute.sql` — clears advisor warnings on `profiles_block_sensitive_client_update` |
| 4 | `sql/security_advisor_fixes.sql` — optional; legacy RPC lockdown |
| 5 | **`sql/security_rls_tighten_launch.sql`** — pre-launch: drop stray Lovable policies, deny anon on profiles, lock all SECURITY DEFINER funcs |
| 6 | `sql/profiles_client_column_grants.sql` — **optional** narrow `SELECT` on `profiles` (keeps `x_username` / `wallet_address` updates) |

Render **`SUPABASE_SERVICE_ROLE_KEY`** bypasses RLS; Lovable must use **`VITE_API_URL`**, not direct Supabase writes to money tables.

---

## Optional / situational

| File | When |
|------|------|
| `sql/notification_preferences.sql` | If Lovable notifications table missing |
| `sql/campaign_templates.sql` or `campaign_templates_worker_only.sql` | Campaign templates feature |
| `sql/admin_nonces_message.sql` | Admin SIWS nonce column tweak |
| `sql/security_advisor_fixes.sql` | Supabase advisor suggested |
| `sql/security_rls_explicit_deny.sql` | Extra RLS deny policies |

---

## Quick verify (after migrations)

```sql
-- Bounty action types only
select distinct action_type from public.submissions;

-- Admin review status allowed
select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.campaigns'::regclass and conname = 'campaigns_status_check';

-- Payout functions exist
select proname from pg_proc
where proname in ('atomic_request_payout', 'queue_raider_payout');
```

Expected: five bounty `action_type` values (or empty table); status check includes `pending_admin_review`.

### Early Adopters (after step 6d)

```sql
-- Tables exist
select to_regclass('public.ea_invites'), to_regclass('public.ea_tester_profiles');

-- Subscription / beta tx purposes allowed
select pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.used_transactions'::regclass
  and conname = 'used_transactions_purpose_check';

-- Payout RPC (v2 rewards)
select proname from pg_proc where proname = 'ea_apply_beta_payout';
```