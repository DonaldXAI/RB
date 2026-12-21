-- RaidHive x Cherry mini app: Full Main-Site Parity + Bio-Code X Verification.
-- Paste into the Supabase SQL Editor and run. Idempotent: safe to run more than once.
--
-- Rule: the Cherry mini app is a wrap of raidhive.xyz. The ONLY substitution is X OAuth / X sign-in,
-- replaced inside Cherry by pasting an X profile link, receiving a one-time bio code, and proving
-- ownership when that code is in the X bio (or optional public post).
-- Once proven and main-site X eligibility passes, profiles.x_username, profiles.x_followers,
-- profiles.x_badge_type, profiles.verification_status, and profiles.is_crypto_verified are written
-- identically to the main site, and cherry_x_profile_reviews.x_user_id links the unique numeric X user ID.
-- Existing accounts are never overwritten or auto-merged. X-only profiles (cherry_id is null) are untouched.

-- 1. Cherry account key on profiles
alter table public.profiles
  add column if not exists cherry_id text;

create unique index if not exists profiles_cherry_id_uidx
  on public.profiles (cherry_id)
  where cherry_id is not null;

-- 2. Cherry eligibility table (kept for backwards compatibility; main-site X eligibility rules apply)
create table if not exists public.cherry_eligibility (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  cherry_account_created_at timestamptz,
  cherry_profile_fetched_at timestamptz,
  passed boolean not null default false,
  checked_at timestamptz,
  checklist jsonb,
  updated_at timestamptz not null default now()
);

alter table public.cherry_eligibility enable row level security;
revoke all on table public.cherry_eligibility from public, anon, authenticated;
grant all on table public.cherry_eligibility to service_role;

-- 3. RaidHive Verified columns on profiles
alter table public.profiles add column if not exists verification_status text;
alter table public.profiles add column if not exists is_crypto_verified boolean not null default false;

-- 4. Cherry X bio-code ownership & numeric X user ID linking table
create table if not exists public.cherry_x_profile_reviews (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  x_handle text not null,
  x_profile_url text not null,
  x_user_id text,
  bio_code text,
  bio_code_issued_at timestamptz,
  bio_code_expires_at timestamptz,
  bio_verified_at timestamptz,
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

alter table public.cherry_x_profile_reviews add column if not exists x_user_id text;
alter table public.cherry_x_profile_reviews add column if not exists bio_code text;
alter table public.cherry_x_profile_reviews add column if not exists bio_code_issued_at timestamptz;
alter table public.cherry_x_profile_reviews add column if not exists bio_code_expires_at timestamptz;
alter table public.cherry_x_profile_reviews add column if not exists bio_verified_at timestamptz;

alter table public.cherry_x_profile_reviews drop constraint if exists cherry_x_profile_reviews_status_check;
alter table public.cherry_x_profile_reviews add constraint cherry_x_profile_reviews_status_check
  check (status in ('pending', 'approved', 'rejected'));

alter table public.cherry_x_profile_reviews drop constraint if exists cherry_x_profile_reviews_followers_check;
alter table public.cherry_x_profile_reviews add constraint cherry_x_profile_reviews_followers_check
  check (x_followers is null or x_followers >= 0);

create index if not exists cherry_x_profile_reviews_status_idx
  on public.cherry_x_profile_reviews (status, submitted_at);

-- Unique numeric X user ID across Cherry accounts (prevents two Cherry accounts linking the same X account)
create unique index if not exists cherry_x_profile_reviews_x_user_id_uidx
  on public.cherry_x_profile_reviews (x_user_id)
  where x_user_id is not null;

comment on table public.cherry_x_profile_reviews is
  'Cherry mini app X ownership proof via one-time bio code and unique numeric x_user_id. Main-site eligibility, bounties, callers, early adopters, and payouts run unchanged. Server-only.';

-- Locked to the server: RLS on, no policies, no access for anon/authenticated.
alter table public.cherry_x_profile_reviews enable row level security;
revoke all on table public.cherry_x_profile_reviews from public, anon, authenticated;
grant all on table public.cherry_x_profile_reviews to service_role;

-- Note: public.submissions is NOT altered (bounty submissions use the exact main-site verified/rejected statuses).

-- Check (read only): Cherry accounts, proven x_username, numeric x_user_id, and RaidHive Verified state.
select p.id, p.cherry_id, p.x_username, x.x_user_id, x.status as x_status,
       x.bio_verified_at, p.x_followers, p.verification_status, p.is_crypto_verified
from public.profiles p
left join public.cherry_x_profile_reviews x on x.profile_id = p.id
where p.cherry_id is not null
order by x.updated_at desc nulls last;
