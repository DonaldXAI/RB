-- Run once in Supabase after deploying base-pool + rank-gate backend.

alter table public.caller_stats
  add column if not exists quality_calls int not null default 0;

-- Restore calls hidden by mistaken untracked_dead reject (keep annatrader22 hidden on caller row).
update public.caller_calls c
   set moderation_status = 'published',
       reject_reason = null
 where c.moderation_status = 'rejected'
   and c.reject_reason = 'untracked_dead'
   and c.is_demo = false
   and c.caller_id not in (
     select id from public.callers where lower(handle) like 'annatrader22%' or is_hidden = true
   );

-- Stats: quality_calls for rank gate (matches leaderboard period filter).
create or replace function public.refresh_caller_stats(p_caller_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int;
  v_quality int;
  v_wins int;
  v_rugs int;
  v_high int;
  v_avg_peak numeric;
  v_win_rate numeric;
  v_rug_rate numeric;
  v_high_rate numeric;
  v_alpha numeric;
begin
  select count(*)::int,
         count(*) filter (where quality_passed),
         count(*) filter (where is_win and quality_passed),
         count(*) filter (where is_rug),
         count(*) filter (where is_high_risk),
         coalesce(avg(peak_multiple) filter (where quality_passed), 0)
    into v_total, v_quality, v_wins, v_rugs, v_high, v_avg_peak
    from public.caller_calls
   where caller_id = p_caller_id
     and moderation_status = 'published'
     and is_demo = false;

  if v_total = 0 then
    delete from public.caller_stats where caller_id = p_caller_id;
    return;
  end if;

  v_win_rate := case when v_quality > 0 then (v_wins::numeric / v_quality::numeric) * 100 else 0 end;
  v_rug_rate := (v_rugs::numeric / v_total::numeric) * 100;
  v_high_rate := (v_high::numeric / v_total::numeric) * 100;
  v_alpha := public.compute_alpha_score(v_win_rate, v_avg_peak, v_quality, v_rug_rate, v_high_rate);

  insert into public.caller_stats (
    caller_id, total_calls, quality_calls, win_rate, avg_peak_multiple, rug_rate, high_risk_rate, alpha_score, updated_at
  )
  values (p_caller_id, v_total, v_quality, v_win_rate, v_avg_peak, v_rug_rate, v_high_rate, v_alpha, now())
  on conflict (caller_id) do update set
    total_calls = excluded.total_calls,
    quality_calls = excluded.quality_calls,
    win_rate = excluded.win_rate,
    avg_peak_multiple = excluded.avg_peak_multiple,
    rug_rate = excluded.rug_rate,
    high_risk_rate = excluded.high_risk_rate,
    alpha_score = excluded.alpha_score,
    updated_at = excluded.updated_at;
end;
$$;

-- Rank only callers with >= 2 quality_passed calls (must match CALLER_MIN_QUALITY_CALLS_FOR_RANK default).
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
           row_number() over (order by cs.alpha_score desc, cs.quality_calls desc, cs.updated_at desc) as rnk
    from public.caller_stats cs
    join public.callers c on c.id = cs.caller_id
    where c.is_demo = false
      and c.is_hidden = false
      and cs.quality_calls >= 3
  )
  update public.caller_stats cs
     set rank = ranked.rnk
    from ranked
   where cs.caller_id = ranked.caller_id;
end;
$$;

do $$
declare r record;
begin
  for r in select id from public.callers where is_demo = false and is_hidden = false loop
    perform public.refresh_caller_stats(r.id);
  end loop;
  perform public.refresh_all_caller_ranks();
end $$;