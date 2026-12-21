-- RaidHive x Cherry mini app: manual X profile review + Cherry pass.
-- Paste into the Supabase SQL Editor and run. Idempotent: safe to run more than once.
-- Includes everything from SUPABASE_PASTE_cherry_verified.sql, so run this one even if you
-- never ran the earlier file.
--
-- Rule: a Cherry account is RaidHive Verified only when the automatic Cherry checks pass
-- (Cherry account >= 90 days + valid Solana wallet) AND the manual X profile review is approved.
-- X-only profiles (cherry_id is null) are never changed.

-- 1. Cherry account key on profiles
alter table public.profiles
  add column if not exists cherry_id text;

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;

-- 2. Cherry eligibility table (automatic Cherry checks)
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
  'Cherry mini app automatic eligibility (Cherry account age >= 90 days + Solana wallet). RaidHive Verified also needs an approved row in cherry_x_profile_reviews. Server-only.';

alter table public.cherry_eligibility enable row level security;
revoke all on table public.cherry_eligibility from public, anon, authenticated;
grant all on table public.cherry_eligibility to service_role;

-- 3. RaidHive Verified columns
alter table public.profiles add column if not exists verification_status text;
alter table public.profiles add column if not exists is_crypto_verified boolean not null default false;

-- 4. Manual X profile review (one pasted X profile link per Cherry account)
create table if not exists public.cherry_x_profile_reviews (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  x_handle text not null,
  x_profile_url text not null,
  status text not null default 'pending',
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by text,
  reject_reason_code text,
  reject_reason text,
  x_followers integer,
  x_badge_type text,
  updated_at timestamptz not null default now()
);

alter table public.cherry_x_profile_reviews drop constraint if exists cherry_x_profile_reviews_status_check;
alter table public.cherry_x_profile_reviews add constraint cherry_x_profile_reviews_status_check
  check (status in ('pending', 'approved', 'rejected'));

alter table public.cherry_x_profile_reviews drop constraint if exists cherry_x_profile_reviews_followers_check;
alter table public.cherry_x_profile_reviews add constraint cherry_x_profile_reviews_followers_check
  check (x_followers is null or x_followers >= 0);

create index if not exists cherry_x_profile_reviews_status_idx
  on public.cherry_x_profile_reviews (status, submitted_at);

comment on table public.cherry_x_profile_reviews is
  'Cherry mini app manual X profile review. User pastes one X profile link (locked afterwards; support/admin can change or reset). Admin approves with the X follower count, or rejects with a reason. Server-only.';

-- Locked to the server: RLS on, no policies, no access for anon/authenticated.
alter table public.cherry_x_profile_reviews enable row level security;
revoke all on table public.cherry_x_profile_reviews from public, anon, authenticated;
grant all on table public.cherry_x_profile_reviews to service_role;

-- 5. Bounty submissions from Cherry X posts can wait for manual review (status 'pending').
--    Existing rows are only 'verified' or 'rejected', so this only widens the allowed values.
alter table public.submissions drop constraint if exists submissions_status_check;
alter table public.submissions add constraint submissions_status_check
  check (status = any (array['rejected'::text, 'verified'::text, 'pending'::text]));

-- 6. Backfill Cherry accounts to the new rule.
-- The profiles trigger blocks verification changes from anyone except the backend.
-- The SQL Editor is not the service role, so that trigger is paused for these statements
-- and switched back on straight after, in the same run.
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

-- 6a. Automatic Cherry checks passed AND manual X review approved -> verified.
update public.profiles p
set verification_status = 'verified',
    is_crypto_verified = true
from public.cherry_eligibility c, public.cherry_x_profile_reviews x
where c.profile_id = p.id
  and x.profile_id = p.id
  and p.cherry_id is not null
  and c.passed = true
  and c.checked_at is not null
  and x.status = 'approved'
  and (p.verification_status is distinct from 'verified' or p.is_crypto_verified is distinct from true);

-- 6b. Automatic Cherry checks failed, or manual X review rejected -> rejected.
update public.profiles p
set verification_status = 'rejected',
    is_crypto_verified = false
where p.cherry_id is not null
  and (
    exists (
      select 1 from public.cherry_eligibility c
      where c.profile_id = p.id and c.checked_at is not null and c.passed = false
    )
    or exists (
      select 1 from public.cherry_x_profile_reviews x
      where x.profile_id = p.id and x.status = 'rejected'
    )
  )
  and (p.verification_status is distinct from 'rejected' or p.is_crypto_verified is distinct from false);

-- 6c. Cherry accounts the previous version marked verified on the automatic pass alone,
--     whose X review is not approved yet -> verification pending.
update public.profiles p
set verification_status = 'pending',
    is_crypto_verified = false
where p.cherry_id is not null
  and p.verification_status = 'verified'
  and not exists (
    select 1 from public.cherry_x_profile_reviews x
    where x.profile_id = p.id and x.status = 'approved'
  );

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

-- Check (read only): Cherry accounts, their manual X review and RaidHive Verified state.
select p.id, p.cherry_id, c.passed as cherry_passed, c.checked_at,
       x.x_handle, x.status as x_review_status, x.x_followers as x_review_followers,
       p.verification_status, p.is_crypto_verified
from public.profiles p
left join public.cherry_eligibility c on c.profile_id = p.id
left join public.cherry_x_profile_reviews x on x.profile_id = p.id
where p.cherry_id is not null
order by c.checked_at desc nulls last;
