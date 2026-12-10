-- Paste in Supabase SQL Editor: find missing columns for GET /api/notifications.

select 'profiles.notification_preferences' as item,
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
);

select conname, pg_get_constraintdef(oid) as def
from pg_constraint
where conrelid = 'public.campaigns'::regclass
  and contype = 'c'
  and conname ilike '%status%';