-- Telegram support bot (webhook + tickets). Run once in Supabase SQL Editor.

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  category text not null,
  body text not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  telegram_chat_id text not null,
  telegram_user_id text not null,
  telegram_username text,
  profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists support_tickets_created_idx on public.support_tickets (created_at desc);
create index if not exists support_tickets_status_idx on public.support_tickets (status, created_at desc);

create table if not exists public.telegram_support_sessions (
  telegram_chat_id text primary key,
  pending_category text,
  updated_at timestamptz not null default now()
);

create table if not exists public.telegram_webhook_updates (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);

alter table public.support_tickets enable row level security;
alter table public.telegram_support_sessions enable row level security;
alter table public.telegram_webhook_updates enable row level security;

revoke all on table public.support_tickets from anon, authenticated;
revoke all on table public.telegram_support_sessions from anon, authenticated;
revoke all on table public.telegram_webhook_updates from anon, authenticated;