-- X pay tiers: 0.5x no badge, 1.0x verified (blue), 2.0x gold / org (grey).
-- Run once in Supabase SQL Editor after profiles eligibility columns exist.
--
-- Bulk profile updates hit profiles_block_sensitive_client_update (FORBIDDEN unless
-- service_role). SQL Editor runs as postgres — disable that trigger for the backfill only.

alter table public.profiles drop constraint if exists profiles_badge_multiplier_range;

alter table public.profiles
  add constraint profiles_badge_multiplier_range
  check (badge_multiplier >= 0.5 and badge_multiplier <= 2);

create or replace function public.sync_profile_badge_multiplier() returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.badge_multiplier := case coalesce(new.x_badge_type, 'none')
    when 'gold' then 2.0
    when 'grey' then 2.0
    when 'blue' then 1.0
    else 0.5
  end;
  return new;
end;
$$;

drop trigger if exists profiles_badge_multiplier_sync on public.profiles;
create trigger profiles_badge_multiplier_sync
before insert or update of x_badge_type on public.profiles
for each row execute function public.sync_profile_badge_multiplier();

alter table public.profiles disable trigger profiles_block_sensitive_client_update;

update public.profiles
set badge_multiplier = case coalesce(x_badge_type, 'none')
  when 'gold' then 2.0
  when 'grey' then 2.0
  when 'blue' then 1.0
  else 0.5
end
where badge_multiplier is distinct from case coalesce(x_badge_type, 'none')
  when 'gold' then 2.0
  when 'grey' then 2.0
  when 'blue' then 1.0
  else 0.5
end;

alter table public.profiles enable trigger profiles_block_sensitive_client_update;