-- Unblock OHLCV re-chart for rows that were marked attempted while peak still equals entry (PUMPC / wiped peaks).

update public.caller_calls
   set chart_backfill_attempted_at = null
 where is_demo = false
   and moderation_status = 'published'
   and entry_mc > 100
   and peak_mc = entry_mc
   and chart_backfill_attempted_at is not null;