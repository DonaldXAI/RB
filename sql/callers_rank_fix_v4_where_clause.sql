-- Supabase rejects UPDATE without WHERE. Run once if repair reconcile failed on refresh_all_caller_ranks.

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

select public.refresh_all_caller_ranks();