-- Early Adopters module (standalone; does not alter bounty/campaign RPCs).
-- Run once in Supabase SQL Editor. Worker uses service_role only.

alter table public.used_transactions drop constraint if exists used_transactions_purpose_check;
alter table public.used_transactions add constraint used_transactions_purpose_check
  check (purpose in ('deposit', 'ad', 'payout', 'ea_subscription', 'ea_beta_balance'));

create sequence if not exists public.ea_tester_number_seq start 1;

-- Payment intents (subscriptions + future beta balance top-ups)
create table if not exists public.ea_payment_intents (
  id uuid primary key default gen_random_uuid(),
  public_ref text not null unique,
  intent_type text not null check (intent_type in ('subscription', 'beta_balance')),
  founder_id uuid not null references public.profiles (id) on delete cascade,
  amount_usdc numeric not null check (amount_usdc > 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'expired')),
  tx_signature text unique,
  metadata jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

create index if not exists ea_payment_intents_founder_idx on public.ea_payment_intents (founder_id, status);

create table if not exists public.ea_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_key text not null unique,
  payload jsonb not null,
  processed_at timestamptz not null default now()
);

create table if not exists public.ea_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade unique,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  niches text[] not null default '{}',
  devices text[] not null default '{}',
  sample_feedback text not null,
  optional_social_url text,
  x_oauth_user_id text,
  x_username text,
  x_followers int,
  wallet_tx_count int,
  wallet_first_tx_at timestamptz,
  rejection_reason text,
  reviewed_at timestamptz,
  reviewer_note text,
  reapply_after timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ea_tester_profiles (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  tester_number int not null unique default nextval('public.ea_tester_number_seq'),
  niches text[] not null default '{}',
  devices text[] not null default '{}',
  is_available boolean not null default true,
  ghost_streak int not null default 0 check (ghost_streak >= 0),
  reports_submitted int not null default 0,
  reports_approved int not null default 0,
  missions_completed int not null default 0,
  rating_sum int not null default 0,
  rating_count int not null default 0,
  tester_terms_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.ea_oauth_tokens (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  x_user_id text not null,
  x_username text not null,
  x_followers int,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.ea_founder_subscriptions (
  id uuid primary key default gen_random_uuid(),
  founder_id uuid not null references public.profiles (id) on delete cascade,
  tier text not null check (tier in ('standard', 'discounted')),
  amount_usdc numeric not null,
  tx_signature text not null unique,
  payment_intent_id uuid references public.ea_payment_intents (id),
  status text not null default 'active' check (status in ('active', 'expired', 'cancelled')),
  current_period_end timestamptz not null,
  invites_used int not null default 0 check (invites_used >= 0),
  invites_limit int not null default 40,
  founder_terms_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists ea_founder_sub_active_idx
  on public.ea_founder_subscriptions (founder_id, status, current_period_end desc);

create table if not exists public.ea_founder_reputation (
  founder_id uuid primary key references public.profiles (id) on delete cascade,
  invites_sent int not null default 0,
  missions_closed int not null default 0,
  rating_sum int not null default 0,
  rating_count int not null default 0,
  approval_time_sum_hours numeric not null default 0,
  approval_time_count int not null default 0
);

create table if not exists public.ea_founder_beta_balances (
  founder_id uuid primary key references public.profiles (id) on delete cascade,
  balance_usdc numeric not null default 0 check (balance_usdc >= 0),
  reserved_usdc numeric not null default 0 check (reserved_usdc >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.ea_founder_beta_ledger (
  id uuid primary key default gen_random_uuid(),
  founder_id uuid not null references public.profiles (id) on delete cascade,
  invite_id uuid,
  amount_usdc numeric not null,
  entry_type text not null check (entry_type in ('deposit', 'reserve', 'release', 'payout_debit')),
  tx_signature text,
  created_at timestamptz not null default now()
);

create table if not exists public.ea_invites (
  id uuid primary key default gen_random_uuid(),
  founder_id uuid not null references public.profiles (id) on delete cascade,
  tester_user_id uuid not null references public.profiles (id) on delete cascade,
  project_name text not null,
  test_url text not null,
  instructions text not null,
  checklist_items text[] not null default '{}',
  status text not null default 'pending' check (status in (
    'pending', 'declined', 'accepted', 'cancelled', 'withdrawn',
    'report_submitted', 'approved', 'rejected', 'expired'
  )),
  reward_usdc numeric check (reward_usdc is null or reward_usdc >= 0),
  reserved_usdc numeric not null default 0,
  compensation_type text not null default 'reputation_only'
    check (compensation_type in ('reputation_only', 'usdc')),
  accepted_at timestamptz,
  report_due_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists ea_invites_founder_idx on public.ea_invites (founder_id, status, created_at desc);
create index if not exists ea_invites_tester_idx on public.ea_invites (tester_user_id, status, created_at desc);

create table if not exists public.ea_messages (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null references public.ea_invites (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.ea_reports (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null unique references public.ea_invites (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  screenshot_urls text[] not null default '{}',
  checklist_answers jsonb not null default '{}'::jsonb,
  status text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected')),
  admin_override text check (admin_override is null or admin_override in ('approved', 'rejected')),
  founder_decided_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.ea_ratings (
  invite_id uuid not null references public.ea_invites (id) on delete cascade,
  rater_id uuid not null references public.profiles (id) on delete cascade,
  ratee_id uuid not null references public.profiles (id) on delete cascade,
  score int not null check (score between 1 and 5),
  created_at timestamptz not null default now(),
  primary key (invite_id, rater_id)
);

-- RLS: deny client access (worker only)
alter table public.ea_payment_intents enable row level security;
alter table public.ea_webhook_events enable row level security;
alter table public.ea_applications enable row level security;
alter table public.ea_tester_profiles enable row level security;
alter table public.ea_oauth_tokens enable row level security;
alter table public.ea_founder_subscriptions enable row level security;
alter table public.ea_founder_reputation enable row level security;
alter table public.ea_founder_beta_balances enable row level security;
alter table public.ea_founder_beta_ledger enable row level security;
alter table public.ea_invites enable row level security;
alter table public.ea_messages enable row level security;
alter table public.ea_reports enable row level security;
alter table public.ea_ratings enable row level security;

-- Beta payout (optional; worker calls when REWARDS_ENABLED)
create or replace function public.ea_apply_beta_payout(p_invite_id uuid, p_amount numeric)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
begin
  if p_amount is null or p_amount <= 0 then
    return false;
  end if;
  select * into inv from public.ea_invites where id = p_invite_id for update;
  if not found then
    raise exception 'invite not found';
  end if;
  if inv.reserved_usdc < p_amount then
    raise exception 'insufficient reserve';
  end if;
  update public.ea_founder_beta_balances
  set reserved_usdc = reserved_usdc - p_amount,
      balance_usdc = balance_usdc - p_amount,
      updated_at = now()
  where founder_id = inv.founder_id;
  update public.profiles
  set pending_usdc = pending_usdc + p_amount,
      total_earned_usdc = total_earned_usdc + p_amount
  where id = inv.tester_user_id;
  insert into public.ea_founder_beta_ledger (founder_id, invite_id, amount_usdc, entry_type)
  values (inv.founder_id, p_invite_id, -p_amount, 'payout_debit');
  return true;
end;
$$;

revoke all on function public.ea_apply_beta_payout(uuid, numeric) from public, anon, authenticated;
grant execute on function public.ea_apply_beta_payout(uuid, numeric) to service_role;