-- Fix ad_banner_bookings RLS: worker-only (Render service_role).
-- Your DB had legacy policies "Public read active banner" and "Users insert own banner booking"
-- which bypass payment verification. Run once in Supabase SQL Editor.

alter table public.ad_banner_bookings enable row level security;

revoke all on table public.ad_banner_bookings from anon, authenticated;

drop policy if exists "Public read active banner" on public.ad_banner_bookings;
drop policy if exists "Users insert own banner booking" on public.ad_banner_bookings;
drop policy if exists client_no_access on public.ad_banner_bookings;

create policy client_no_access
  on public.ad_banner_bookings
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- Security Advisor: block anon/authenticated from EXECUTE on SECURITY DEFINER ad RPCs.
-- (REVOKE FROM PUBLIC alone does not remove anon/authenticated grants in Supabase.)
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array[
        'reserve_ad_banner_slot',
        'confirm_ad_banner_booking',
        'ad_banner_starts_on_count',
        'release_expired_ad_reservations',
        'bump_ad_stat'
      ])
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
    raise notice 'ad rpc locked: %', r.sig;
  end loop;
end $$;