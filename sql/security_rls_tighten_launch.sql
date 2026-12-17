-- Pre-launch RLS tighten (Supabase SQL Editor — safe to re-run).
-- Run AFTER security_rls_hardening.sql + security_rls_explicit_deny.sql.
-- Render service_role is unchanged; browsers must not touch money paths.

-- -----------------------------------------------------------------------------
-- 1) Drop legacy Lovable / advisor policies that opened money tables
-- -----------------------------------------------------------------------------
do $$
declare
  pol record;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = any (array[
        'ad_banner_bookings',
        'campaigns',
        'submissions',
        'payout_requests',
        'used_transactions',
        'profiles',
        'campaign_drafts',
        'saved_campaigns',
        'campaign_templates',
        'rhive_buyback_receipts'
      ])
      and policyname not in ('client_no_access', 'profiles_select_own', 'profiles_update_own_safe')
  loop
    execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
    raise notice 'dropped policy % on %', pol.policyname, pol.tablename;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 2) Enable RLS on every public app table (no-op if already on)
-- -----------------------------------------------------------------------------
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'profiles',
    'campaigns',
    'submissions',
    'payout_requests',
    'ad_banner_bookings',
    'used_transactions',
    'admin_nonces',
    'admin_audit_logs',
    'campaign_drafts',
    'saved_campaigns',
    'campaign_templates',
    'rhive_buyback_receipts'
  ]
  loop
    execute format('alter table if exists public.%I enable row level security', tbl);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 3) Worker-only tables: revoke + explicit deny (anon + authenticated)
-- -----------------------------------------------------------------------------
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'admin_audit_logs',
    'admin_nonces',
    'used_transactions',
    'campaign_templates',
    'campaign_drafts',
    'saved_campaigns',
    'rhive_buyback_receipts',
    'campaigns',
    'submissions',
    'payout_requests',
    'ad_banner_bookings'
  ]
  loop
    execute format('revoke all on table public.%I from anon, authenticated', tbl);
    execute format('drop policy if exists client_no_access on public.%I', tbl);
    execute format(
      'create policy client_no_access on public.%I for all to anon, authenticated using (false) with check (false)',
      tbl
    );
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 4) profiles: no anon; authenticated read/update own row only (trigger guards money)
--
-- Lovable direct client (intentional):
--   SELECT own row | UPDATE x_username, wallet_address (+ display_name / notification_preferences OK)
--   Storage: ad-banners uploads only
--   No client writes to verification, Telegram, balances, strikes, RHIVE, etc. (trigger blocks those)
-- Optional narrower SELECT: sql/profiles_client_column_grants.sql
-- -----------------------------------------------------------------------------
revoke all on table public.profiles from anon;
revoke insert, delete on table public.profiles from authenticated;
grant select, update on table public.profiles to authenticated;

drop policy if exists profiles_deny_anon on public.profiles;
create policy profiles_deny_anon
  on public.profiles for all
  to anon
  using (false)
  with check (false);

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
  on public.profiles for select
  to authenticated
  using (id = auth.uid());

drop policy if exists profiles_update_own_safe on public.profiles;
create policy profiles_update_own_safe
  on public.profiles for update
  to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Columns referenced by the guard (no-op if already present from earlier migrations)
alter table public.profiles add column if not exists total_earned_usdc numeric not null default 0;
alter table public.profiles add column if not exists referral_code text;
alter table public.profiles add column if not exists notification_preferences jsonb not null default '{}'::jsonb;

-- Extended client-update guard (verification, telegram, balances, referrals — API only)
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

-- -----------------------------------------------------------------------------
-- 5) Lock every public SECURITY DEFINER routine from browser roles
-- -----------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;