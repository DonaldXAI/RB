-- Undo callers_launch_data_fixup_v2.sql $1 reset on launch-seed rows.
-- Marks placeholders untracked so they show in feed (price unavailable) until Birdeye/chart backfill.
-- Run once, then deploy fixed backend + let cron reconcile (CALLER_REPAIR_POOL_MC only once if needed).

update public.caller_calls
   set tracking_status = 'untracked',
       is_win = false,
       is_rug = false,
       win_eligible_since = null,
       quality_passed = false
 where is_demo = false
   and moderation_status = 'published'
   and bond_tx_signature like 'launchseed%'
   and entry_mc <= 2
   and peak_mc <= 2
   and current_mc <= 2;

-- Optional: refresh stats after deploy runs v7 functions
-- select public.refresh_all_caller_ranks();