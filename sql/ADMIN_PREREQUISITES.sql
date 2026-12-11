-- RaidHive admin (Supabase) — run once if admin SIWS or compliance queue fails.
-- Safe to re-run (IF NOT EXISTS / idempotent guards).

-- 1) SIWS nonce storage (schema.sql already creates admin_nonces on greenfield)
create table if not exists public.admin_nonces (
  nonce text primary key,
  admin_wallet text not null,
  message text not null default '',
  message_timestamp timestamptz,
  created_at timestamptz not null default now()
);

alter table public.admin_nonces add column if not exists admin_wallet text;
alter table public.admin_nonces add column if not exists message text;
alter table public.admin_nonces add column if not exists message_timestamp timestamptz;
alter table public.admin_nonces add column if not exists created_at timestamptz not null default now();

update public.admin_nonces set message = '' where message is null;
alter table public.admin_nonces alter column message set default '';
alter table public.admin_nonces alter column message set not null;

create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  admin_wallet text not null,
  action text not null,
  target_type text not null,
  target_id text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_nonces enable row level security;
alter table public.admin_audit_logs enable row level security;

revoke all on table public.admin_nonces from anon, authenticated;
revoke all on table public.admin_audit_logs from anon, authenticated;

-- 2) High-value pool compliance queue
alter table public.campaigns add column if not exists admin_compliance_reviewed_at timestamptz;
alter table public.campaigns add column if not exists admin_compliance_rejection_reason text;

-- pending_admin_review status (requires campaigns_status_check update)
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'campaigns_status_check' and conrelid = 'public.campaigns'::regclass
  ) then
    alter table public.campaigns drop constraint campaigns_status_check;
  end if;
  alter table public.campaigns add constraint campaigns_status_check check (
    status in (
      'awaiting_deposit',
      'pending_admin_review',
      'active',
      'paused',
      'hidden',
      'expired',
      'refund_queued',
      'completed'
    )
  );
exception when others then
  null;
end $$;