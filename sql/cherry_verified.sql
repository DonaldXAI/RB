-- RaidHive x Cherry mini app: Cherry eligibility pass = RaidHive Verified (+ seal).
-- Paste into the Supabase SQL Editor and run. Idempotent: safe to run more than once.
--
-- 1. Adds profiles.cherry_id if it is missing (Cherry account key; server-only).
-- 2. Creates public.cherry_eligibility if it is missing (Cherry account date + check result).
-- 3. Makes sure the RaidHive Verified columns exist (they already do on the live project).
-- 4. Marks Cherry accounts that already passed the Cherry check as RaidHive Verified
--    (verification_status = 'verified', is_crypto_verified = true), the same state the
--    main-site X check sets. X-only profiles (cherry_id is null) are never touched.
--
-- No policy change is needed for the verified badge: the badge is read from
-- profiles.verification_status and profiles.is_crypto_verified, which signed-in users
-- can already read. From now on the backend writes this state on every Cherry check.

-- 1. Cherry account key on profiles -------------------------------------------------
alter table public.profiles
  add column if not exists cherry_id text;

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;

-- 2. Cherry eligibility table ---------------------------------------------------------
create table if not exists public.cherry_eligibility (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  cherry_account_created_at timestamptz,
  cherry_profile_fetched_at timestamptz,
  passed boolean not null default false,
  checked_at timestamptz,
  checklist jsonb,
  updated_at timestamptz not null default now()
);

comment on table public.cherry_eligibility is
  'Cherry mini app eligibility (Cherry account age >= 90 days + Solana wallet). A stored pass also sets profiles.verification_status = verified and is_crypto_verified = true on that Cherry account. Server-only.';

alter table public.cherry_eligibility enable row level security;

revoke all on table public.cherry_eligibility from public, anon, authenticated;
grant all on table public.cherry_eligibility to service_role;

-- 3. RaidHive Verified columns --------------------------------------------------------
alter table public.profiles add column if not exists verification_status text;
alter table public.profiles add column if not exists is_crypto_verified boolean not null default false;

-- 4. Backfill: Cherry accounts that already passed ------------------------------------
-- The profiles trigger blocks verification changes from anyone except the backend
-- (service role). The SQL Editor is not the service role, so that trigger is paused
-- for this one statement and switched back on straight after, in the same run.
do $$
begin
  if exists (
    select 1 from pg_trigger
    where tgname = 'profiles_block_sensitive_client_update'
      and tgrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles disable trigger profiles_block_sensitive_client_update;
  end if;
end $$;

update public.profiles p
set verification_status = 'verified',
    is_crypto_verified = true
from public.cherry_eligibility c
where c.profile_id = p.id
  and p.cherry_id is not null
  and c.passed = true
  and c.checked_at is not null
  and (p.verification_status is distinct from 'verified' or p.is_crypto_verified is distinct from true);

do $$
begin
  if exists (
    select 1 from pg_trigger
    where tgname = 'profiles_block_sensitive_client_update'
      and tgrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles enable trigger profiles_block_sensitive_client_update;
  end if;
end $$;

-- Check (read only): Cherry accounts and their RaidHive Verified state.
select p.id, p.cherry_id, c.passed as cherry_passed, c.checked_at,
       p.verification_status, p.is_crypto_verified
from public.profiles p
left join public.cherry_eligibility c on c.profile_id = p.id
where p.cherry_id is not null
order by c.checked_at desc nulls last;
