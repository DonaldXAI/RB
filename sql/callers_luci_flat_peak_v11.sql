-- One-shot: collapse LUCI rows with implausible Birdeye token-level peaks (reconcile will keep them flat).

update public.caller_calls
   set peak_mc = entry_mc,
       current_mc = least(current_mc, entry_mc),
       is_win = false,
       win_eligible_since = null,
       chart_backfill_attempted_at = null
 where is_demo = false
   and moderation_status = 'published'
   and token_symbol = 'LUCI'
   and entry_mc >= 1000000
   and peak_mc > entry_mc * 12;