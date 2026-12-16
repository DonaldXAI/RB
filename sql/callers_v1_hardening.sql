-- Callers V1 hardened schema (replaces draft callers_leaderboard.sql if applied).
-- Run once in Supabase SQL Editor.

alter table public.used_transactions drop constraint if exists used_transactions_purpose_check;
alter table public.used_transactions add constraint used_transactions_purpose_check
  check (purpose in ('deposit', 'ad', 'payout', 'ea_subscription', 'ea_beta_balance', 'caller_bond'));

drop table if exists public.caller_reports cascade;
drop table if exists public.caller_stats cascade;
drop table if exists public.caller_calls cascade;
drop table if exists public.callers cascade;

create table if not exists public.callers (
  id uuid primary key default gen_random_uuid(),
  handle text not null,
  display_name text,
  platform text not null check (platform in ('x', 'telegram')),
  avatar_url text,
  profile_url text,
  profile_id uuid references public.profiles (id) on delete set null,
  claimed_at timestamptz,
  is_rhive_verified boolean not null default false,
  is_identity_verified boolean not null default false,
  verified_wallet text,
  bio text,
  is_demo boolean not null default false,
  is_hidden boolean not null default false,
  created_at timestamptz not null default now(),
  constraint callers_handle_unique unique (handle)
);

create index if not exists callers_handle_idx on public.callers (handle);
create index if not exists callers_profile_idx on public.callers (profile_id);

create table if not exists public.caller_calls (
  id uuid primary key default gen_random_uuid(),
  caller_id uuid not null references public.callers (id) on delete cascade,
  submitted_by_profile_id uuid references public.profiles (id) on delete set null,
  token_ca text not null,
  token_symbol text,
  token_name text,
  post_url text not null,
  called_at timestamptz not null,
  pair_address text,
  entry_mc numeric not null,
  entry_liquidity_usd numeric,
  peak_mc numeric not null,
  current_mc numeric not null,
  peak_multiple numeric generated always as (
    case when entry_mc > 0 then peak_mc / entry_mc else 0 end
  ) stored,
  win_eligible_since timestamptz,
  is_win boolean not null default false,
  is_rug boolean not null default false,
  is_high_risk boolean not null default false,
  quality_passed boolean not null default false,
  moderation_status text not null default 'pending'
    check (moderation_status in ('pending', 'published', 'rejected')),
  reject_reason text,
  tracking_status text not null default 'tracking'
    check (tracking_status in ('tracking', 'completed')),
  bond_tx_signature text,
  bond_amount_ui numeric,
  bond_status text not null default 'locked'
    check (bond_status in ('locked', 'returned', 'forfeited')),
  bond_refund_tx_signature text,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  constraint caller_calls_bond_tx_unique unique (bond_tx_signature)
);

create index if not exists caller_calls_caller_idx on public.caller_calls (caller_id, called_at desc);
create index if not exists caller_calls_moderation_idx on public.caller_calls (moderation_status, called_at desc);
create index if not exists caller_calls_tracking_idx on public.caller_calls (tracking_status) where moderation_status = 'published';

create table if not exists public.caller_stats (
  caller_id uuid primary key references public.callers (id) on delete cascade,
  total_calls int not null default 0,
  win_rate numeric not null default 0,
  avg_peak_multiple numeric not null default 0,
  rug_rate numeric not null default 0,
  high_risk_rate numeric not null default 0,
  alpha_score numeric not null default 0,
  rank int,
  updated_at timestamptz not null default now()
);

create table if not exists public.caller_reports (
  id uuid primary key default gen_random_uuid(),
  call_id uuid references public.caller_calls (id) on delete set null,
  caller_id uuid references public.callers (id) on delete set null,
  reporter_profile_id uuid references public.profiles (id) on delete set null,
  reason text not null,
  created_at timestamptz not null default now()
);

create or replace function public.compute_alpha_score(
  p_win_rate numeric,
  p_avg_peak numeric,
  p_total_calls int,
  p_rug_rate numeric,
  p_high_risk_rate numeric
) returns numeric
language sql
immutable
as $$
  select greatest(
    0::numeric,
    least(
      100::numeric,
      (coalesce(p_win_rate, 0) * 0.45)
        + (least(coalesce(p_avg_peak, 0), 10) * 4.0)
        + (least(coalesce(p_total_calls, 0), 50) * 0.3)
        - (least(coalesce(p_rug_rate, 0), 100) * 0.15)
        - (least(coalesce(p_high_risk_rate, 0), 100) * 0.1)
    )
  );
$$;

create or replace function public.refresh_caller_stats(p_caller_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total int;
  v_wins int;
  v_rugs int;
  v_high int;
  v_avg_peak numeric;
  v_win_rate numeric;
  v_rug_rate numeric;
  v_high_rate numeric;
  v_alpha numeric;
begin
  select count(*)::int,
         count(*) filter (where is_win),
         count(*) filter (where is_rug),
         count(*) filter (where is_high_risk),
         coalesce(avg(peak_multiple), 0)
    into v_total, v_wins, v_rugs, v_high, v_avg_peak
    from public.caller_calls
   where caller_id = p_caller_id
     and moderation_status = 'published'
     and quality_passed = true
     and is_demo = false;

  if v_total = 0 then
    delete from public.caller_stats where caller_id = p_caller_id;
    return;
  end if;

  v_win_rate := (v_wins::numeric / v_total::numeric) * 100;
  v_rug_rate := (v_rugs::numeric / v_total::numeric) * 100;
  v_high_rate := (v_high::numeric / v_total::numeric) * 100;
  v_alpha := public.compute_alpha_score(v_win_rate, v_avg_peak, v_total, v_rug_rate, v_high_rate);

  insert into public.caller_stats (caller_id, total_calls, win_rate, avg_peak_multiple, rug_rate, high_risk_rate, alpha_score, updated_at)
  values (p_caller_id, v_total, v_win_rate, v_avg_peak, v_rug_rate, v_high_rate, v_alpha, now())
  on conflict (caller_id) do update set
    total_calls = excluded.total_calls,
    win_rate = excluded.win_rate,
    avg_peak_multiple = excluded.avg_peak_multiple,
    rug_rate = excluded.rug_rate,
    high_risk_rate = excluded.high_risk_rate,
    alpha_score = excluded.alpha_score,
    updated_at = excluded.updated_at;
end;
$$;

create or replace function public.refresh_all_caller_ranks()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  with ranked as (
    select caller_id,
           row_number() over (order by alpha_score desc, total_calls desc, updated_at desc) as rnk
    from public.caller_stats cs
    join public.callers c on c.id = cs.caller_id
    where c.is_demo = false and c.is_hidden = false
  )
  update public.caller_stats cs
     set rank = ranked.rnk
    from ranked
   where cs.caller_id = ranked.caller_id;
end;
$$;

alter table public.callers enable row level security;
alter table public.caller_calls enable row level security;
alter table public.caller_stats enable row level security;
alter table public.caller_reports enable row level security;

create policy callers_public_read on public.callers for select to anon, authenticated using (true);
create policy caller_calls_public_read on public.caller_calls for select to anon, authenticated using (true);
create policy caller_stats_public_read on public.caller_stats for select to anon, authenticated using (true);

revoke insert, update, delete on public.callers from anon, authenticated;
revoke insert, update, delete on public.caller_calls from anon, authenticated;
revoke insert, update, delete on public.caller_stats from anon, authenticated;
revoke insert, update, delete on public.caller_reports from anon, authenticated;

-- Demo seed (hidden unless CALLERS_SHOW_DEMO=true on API)
do $$
declare
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid;
begin
  insert into public.callers (handle, display_name, platform, profile_url, is_rhive_verified, is_identity_verified, is_demo, bio)
  values
    ('solanawhale', 'Solana Whale', 'x', 'https://x.com/solanawhale', true, true, true, 'Demo caller'),
    ('degenradar', 'Degen Radar', 'x', 'https://x.com/degenradar', false, false, true, null),
    ('alphahive_tg', 'Alpha Hive', 'telegram', 'https://t.me/alphahive_tg', true, false, true, null),
    ('mintwatch', 'Mint Watch', 'x', 'https://x.com/mintwatch', false, false, true, null),
    ('callbot_sol', 'CallBot SOL', 'telegram', 'https://t.me/callbot_sol', false, false, true, null),
    ('kolstack', 'KOL Stack', 'x', 'https://x.com/kolstack', true, true, true, null),
    ('raidscout', 'Raid Scout', 'x', 'https://x.com/raidscout', false, false, true, null),
    ('chainpulse', 'Chain Pulse', 'telegram', 'https://t.me/chainpulse', false, false, true, null);

  select id into c1 from public.callers where handle = 'solanawhale';
  select id into c2 from public.callers where handle = 'degenradar';
  select id into c3 from public.callers where handle = 'alphahive_tg';
  select id into c4 from public.callers where handle = 'mintwatch';
  select id into c5 from public.callers where handle = 'callbot_sol';
  select id into c6 from public.callers where handle = 'kolstack';
  select id into c7 from public.callers where handle = 'raidscout';
  select id into c8 from public.callers where handle = 'chainpulse';

  insert into public.caller_calls (
    caller_id, token_ca, token_symbol, post_url, called_at, entry_mc, peak_mc, current_mc,
    is_win, quality_passed, moderation_status, tracking_status, is_demo, entry_liquidity_usd
  )
  values
    (c1, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'https://x.com/solanawhale/status/1001', now() - interval '12 days', 42000, 218000, 165000, true, true, 'published', 'completed', true, 25000),
    (c2, 'So11111111111111111111111111111111111111112', 'SOL', 'https://x.com/degenradar/status/2001', now() - interval '5 days', 120000000, 135000000, 128000000, false, true, 'published', 'completed', true, 50000000),
    (c3, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'https://t.me/alphahive_tg/501', now() - interval '6 days', 40000, 96000, 88000, true, true, 'published', 'completed', true, 22000),
    (c6, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'https://x.com/kolstack/status/4001', now() - interval '1 day', 45000, 91000, 86000, true, true, 'published', 'tracking', true, 18000);

  perform public.refresh_caller_stats(c1);
  perform public.refresh_caller_stats(c2);
  perform public.refresh_caller_stats(c3);
  perform public.refresh_caller_stats(c6);
  perform public.refresh_all_caller_ranks();
end;
$$;