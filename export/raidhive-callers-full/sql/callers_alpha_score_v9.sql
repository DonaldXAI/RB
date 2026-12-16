-- Softer rug / high-risk penalties so ranked callers are not all floored at alpha 0.
-- Run after callers_industry_rules_v7.sql, then refresh stats.

create or replace function public.compute_alpha_score(
  p_win_rate numeric,
  p_avg_peak numeric,
  p_total_calls int,
  p_rug_rate numeric,
  p_high_risk_rate numeric
) returns numeric
language sql
immutable
as $$
  select greatest(
    0::numeric,
    least(
      100::numeric,
      (coalesce(p_win_rate, 0) * 0.45)
        + (least(coalesce(p_avg_peak, 0), 10) * 4.0)
        + (least(coalesce(p_total_calls, 0), 50) * 0.3)
        - (least(coalesce(p_rug_rate, 0), 100) * 0.15)
        - (least(coalesce(p_high_risk_rate, 0), 100) * 0.1)
    )
  );
$$;

do $$
declare r record;
begin
  for r in select id from public.callers where is_demo = false loop
    perform public.refresh_caller_stats(r.id);
  end loop;
  perform public.refresh_all_caller_ranks();
end $$;