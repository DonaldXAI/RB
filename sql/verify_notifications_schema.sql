-- Run this ENTIRE file once in Supabase SQL Editor.
-- One results table: every row should show ok = true.

select check_name, ok
from (
  select 'profiles.notification_preferences'::text as check_name,
    exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'profiles' and column_name = 'notification_preferences'
    ) as ok
  union all
  select 'profiles.x_badge_type', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'x_badge_type'
  )
  union all
  select 'profiles.badge_multiplier', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'badge_multiplier'
  )
  union all
  select 'profiles.verification_status', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'verification_status'
  )
  union all
  select 'profiles.is_crypto_verified', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_crypto_verified'
  )
  union all
  select 'profiles.ai_verification_notes', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'ai_verification_notes'
  )
  union all
  select 'campaigns.founder_id', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'founder_id'
  )
  union all
  select 'campaigns.project_name', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'campaigns' and column_name = 'project_name'
  )
  union all
  select 'submissions.raider_id', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'submissions' and column_name = 'raider_id'
  )
  union all
  select 'submissions.earned_usdc', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'submissions' and column_name = 'earned_usdc'
  )
  union all
  select 'payout_requests.user_id', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'payout_requests' and column_name = 'user_id'
  )
  union all
  select 'campaigns.status allows pending_admin_review', exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.campaigns'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%pending_admin_review%'
  )
) checks
order by check_name;