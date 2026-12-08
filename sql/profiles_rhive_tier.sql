-- $RHIVE holder tier cache on RaidHive profiles (server-written only).
alter table public.profiles add column if not exists rhive_tier text;
alter table public.profiles add column if not exists rhive_usd_value numeric;
alter table public.profiles add column if not exists rhive_balance numeric;
alter table public.profiles add column if not exists rhive_tier_checked_at timestamptz;
alter table public.profiles add column if not exists rhive_perks_opt_in boolean not null default false;

alter table public.profiles drop constraint if exists profiles_rhive_tier_check;
alter table public.profiles add constraint profiles_rhive_tier_check
  check (rhive_tier is null or rhive_tier in ('starter', 'silver', 'gold'));

-- Block client JWT updates to tier cache (Render service_role still allowed).
create or replace function public.profiles_block_sensitive_client_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  if current_setting('request.jwt.claim.role', true) = 'service_role' then
    return new;
  end if;

  if auth.uid() is distinct from old.id then
    raise exception 'FORBIDDEN';
  end if;
  if new.available_usdc is distinct from old.available_usdc
    or new.pending_usdc is distinct from old.pending_usdc
    or new.strikes is distinct from old.strikes
    or new.is_banned is distinct from old.is_banned
    or new.badge_multiplier is distinct from old.badge_multiplier
    or new.x_badge_type is distinct from old.x_badge_type
    or new.rhive_tier is distinct from old.rhive_tier
    or new.rhive_usd_value is distinct from old.rhive_usd_value
    or new.rhive_balance is distinct from old.rhive_balance
    or new.rhive_tier_checked_at is distinct from old.rhive_tier_checked_at
    or new.rhive_perks_opt_in is distinct from old.rhive_perks_opt_in
  then
    raise exception 'FORBIDDEN';
  end if;
  return new;
end;
$$;