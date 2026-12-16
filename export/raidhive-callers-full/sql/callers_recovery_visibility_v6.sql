-- After overly-aggressive untrack: refresh ranks from DB stats (no mass status change).
-- Public API will list untracked calls with priceUnavailable=true (MC hidden).

do $$
declare r record;
begin
  for r in select id from public.callers where is_demo = false and is_hidden = false loop
    perform public.refresh_caller_stats(r.id);
  end loop;
  perform public.refresh_all_caller_ranks();
end $$;