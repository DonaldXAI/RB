-- Cherry mini-app identity: stable person id (cherry_id ?? sub from launch token).
-- Idempotent — safe to re-run in Supabase SQL Editor.
--
-- Security: cherry_id is server-only (Render service_role). Authenticated clients
-- must not be able to set/squat another person's Cherry identity.

alter table public.profiles
  add column if not exists cherry_id text;

comment on column public.profiles.cherry_id is
  'Cherry person id (launch token cherry_id, else sub). Nullable for legacy X-only profiles. Server-only — never client-writable.';

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;

-- Block browser/authenticated updates of cherry_id (extends existing guard).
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
    or new.verification_status is distinct from old.verification_status
    or new.is_crypto_verified is distinct from old.is_crypto_verified
    or new.x_followers is distinct from old.x_followers
    or new.x_followed is distinct from old.x_followed
    or new.tg_joined is distinct from old.tg_joined
    or new.telegram_user_id is distinct from old.telegram_user_id
    or new.raider_tier is distinct from old.raider_tier
    or new.total_earned_usdc is distinct from old.total_earned_usdc
    or new.referred_by is distinct from old.referred_by
    or new.referral_code is distinct from old.referral_code
    or new.last_ip is distinct from old.last_ip
    or new.account_age_days is distinct from old.account_age_days
    or new.posts_count is distinct from old.posts_count
    or new.ai_verification_notes is distinct from old.ai_verification_notes
    or new.cherry_id is distinct from old.cherry_id
  then
    raise exception 'FORBIDDEN';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_block_sensitive_client_update on public.profiles;
create trigger profiles_block_sensitive_client_update
  before update on public.profiles
  for each row execute function public.profiles_block_sensitive_client_update();

revoke all on function public.profiles_block_sensitive_client_update() from public, anon, authenticated;
grant execute on function public.profiles_block_sensitive_client_update() to service_role;

-- Column privilege: authenticated/anon cannot UPDATE cherry_id even with table-level UPDATE.
revoke update (cherry_id) on table public.profiles from public, anon, authenticated;
