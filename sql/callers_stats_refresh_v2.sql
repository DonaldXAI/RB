-- Caller stats: include all published calls (high-risk counts toward high_risk_rate).
-- Run once in Supabase after callers_v1_hardening.sql.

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

  insert into public.caller_stats (caller_id, total_calls, win_rate, avg_peak_multiple, rug_rate, high_risk_rate, alpha_score, updated_at)
  values (p_caller_id, v_total, v_win_rate, v_avg_peak, v_rug_rate, v_high_rate, v_alpha, now())
  on conflict (caller_id) do update set
    total_calls = excluded.total_calls,
    win_rate = excluded.win_rate,
    avg_peak_multiple = excluded.avg_peak_multiple,
    rug_rate = excluded.rug_rate,
    high_risk_rate = excluded.high_risk_rate,
    alpha_score = excluded.alpha_score,
    updated_at = excluded.updated_at;
end;
$$;

-- Recompute all stats after function change
do $$
declare r record;
begin
  for r in select id from public.callers where is_demo = false loop
    perform public.refresh_caller_stats(r.id);
  end loop;
  perform public.refresh_all_caller_ranks();
end $$;