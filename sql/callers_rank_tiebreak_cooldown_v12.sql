-- v12 (fixed8): align DB rank tie-break with the API leaderboard + document chart retry cooldown.
-- Safe to re-run. Run AFTER callers_alpha_score_v9.sql (and v10 / v11 if used), then deploy fixed8.
-- The API now computes profile + leaderboard stats from one JS aggregation; this keeps
-- caller_stats.rank (used only by the unranked-roster fallback) in the same order.

create or replace function public.refresh_all_caller_ranks()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.caller_stats set rank = null where rank is not null;

  with ranked as (
    select cs.caller_id,
           row_number() over (
             order by cs.alpha_score desc, cs.quality_calls desc, cs.total_calls desc, c.handle asc
           ) as rnk
    from public.caller_stats cs
    join public.callers c on c.id = cs.caller_id
    where c.is_demo = false
      and c.is_hidden = false
      and cs.quality_calls >= 5
  )
  update public.caller_stats cs
     set rank = ranked.rnk
    from ranked
   where cs.caller_id = ranked.caller_id;
end;
$$;

comment on column public.caller_calls.chart_backfill_attempted_at is
  'Last time Birdeye mcap OHLCV was requested for this call (set on every attempt, never cleared by the backend). Flat / unpriced rows retry only after CALLER_CHART_RETRY_COOLDOWN_MINUTES (x4 after the tracking window). Set to null to force one immediate retry.';

-- One immediate re-chart after deploy for the PUMPC rows (entry = peak = 22734) so the repair path can
-- restore a real peak if Birdeye candles support it. Does NOT change entry/peak values.
update public.caller_calls
   set chart_backfill_attempted_at = null
 where is_demo = false
   and moderation_status = 'published'
   and token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc'
   and peak_mc = entry_mc;

select public.refresh_all_caller_ranks();
