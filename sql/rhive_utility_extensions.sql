-- $RHIVE utility columns + security event log (run once in Supabase SQL Editor).

alter table public.ea_applications
  add column if not exists rhive_usd_at_apply numeric,
  add column if not exists rhive_priority_review boolean not null default false;

create index if not exists ea_applications_rhive_priority_idx
  on public.ea_applications (status, rhive_usd_at_apply desc nulls last, created_at asc);

alter table public.campaigns
  add column if not exists compliance_queue_priority int not null default 0;

create index if not exists campaigns_compliance_priority_idx
  on public.campaigns (status, compliance_queue_priority desc, created_at asc)
  where status = 'pending_admin_review';

alter table public.ad_banner_bookings
  add column if not exists queue_priority int not null default 0;

create index if not exists ad_banner_bookings_queue_priority_idx
  on public.ad_banner_bookings (status, queue_priority desc, created_at asc)
  where status = 'queued';

create table if not exists public.user_security_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists user_security_events_user_created_idx
  on public.user_security_events (user_id, created_at desc);

alter table public.user_security_events enable row level security;
revoke all on table public.user_security_events from anon, authenticated;