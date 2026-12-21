-- Cherry mini-app eligibility deploy script.
-- Canonical DDL lives in:
--   supabase/migrations/20261218_cherry_eligibility.sql
--
-- Paste/run that migration file in the Supabase SQL Editor (idempotent).

-- Cherry mini-app eligibility (separate from main-site X eligibility).
-- Idempotent — safe for supabase db push and SQL Editor re-runs.
--
-- Stores the Cherry account creation date that the BACKEND reads from
-- GET https://chat.cherry.fun/api/miniapp/me with the verified launch token at
-- Cherry sign-in, plus the result of the Cherry eligibility check
-- (Cherry account age >= 90 days AND a valid Solana payout wallet).
--
-- This table never touches profiles.verification_status / is_crypto_verified,
-- so the main-site X check, payouts, submissions and the RaidHive Verified seal
-- are unchanged. Server-only: no anon/authenticated access.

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
  'Cherry mini app eligibility (Cherry account age >= 90 days + Solana wallet). Separate from X eligibility fields on profiles. Server-only.';

alter table public.cherry_eligibility enable row level security;

revoke all on table public.cherry_eligibility from public, anon, authenticated;
grant all on table public.cherry_eligibility to service_role;
