-- Verified Caller & KOL leaderboard (RaidHive /callers)
-- Run once in Supabase SQL Editor. Worker writes via Render service_role only.

create table if not exists public.callers (
  id uuid primary key default gen_random_uuid(),
  handle text not null,
  display_name text,
  platform text not null check (platform in ('x', 'telegram')),
  avatar_url text,
  profile_url text,
  is_verified boolean not null default false,
  verified_wallet text,
  bio text,
  created_at timestamptz not null default now(),
  constraint callers_handle_unique unique (handle)
);

create index if not exists callers_handle_idx on public.callers (handle);
create index if not exists callers_platform_idx on public.callers (platform);
create index if not exists callers_verified_idx on public.callers (is_verified) where is_verified = true;

create table if not exists public.caller_calls (
  id uuid primary key default gen_random_uuid(),
  caller_id uuid not null references public.callers (id) on delete cascade,
  token_ca text not null,
  token_symbol text,
  token_name text,
  post_url text not null,
  called_at timestamptz not null,
  entry_mc numeric not null,
  peak_mc numeric not null,
  current_mc numeric not null,
  peak_multiple numeric generated always as (
    case when entry_mc > 0 then peak_mc / entry_mc else 0 end
  ) stored,
  is_win boolean not null default false,
  is_rug boolean not null default false,
  status text not null default 'tracking' check (status in ('tracking', 'completed')),
  created_at timestamptz not null default now()
);

create index if not exists caller_calls_caller_idx on public.caller_calls (caller_id, called_at desc);
create index if not exists caller_calls_token_ca_idx on public.caller_calls (token_ca);
create index if not exists caller_calls_called_at_idx on public.caller_calls (called_at desc);
create index if not exists caller_calls_tracking_idx on public.caller_calls (status) where status = 'tracking';

create table if not exists public.caller_stats (
  caller_id uuid primary key references public.callers (id) on delete cascade,
  total_calls int not null default 0,
  win_rate numeric not null default 0,
  avg_peak_multiple numeric not null default 0,
  rug_rate numeric not null default 0,
  alpha_score numeric not null default 0,
  rank int,
  updated_at timestamptz not null default now()
);

create index if not exists caller_stats_rank_idx on public.caller_stats (rank asc nulls last);

create or replace function public.compute_alpha_score(
  p_win_rate numeric,
  p_avg_peak numeric,
  p_total_calls int,
  p_rug_rate numeric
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
        - (coalesce(p_rug_rate, 0) * 0.6)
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
  v_avg_peak numeric;
  v_win_rate numeric;
  v_rug_rate numeric;
  v_alpha numeric;
begin
  select count(*)::int,
         count(*) filter (where is_win),
         count(*) filter (where is_rug),
         coalesce(avg(peak_multiple), 0)
    into v_total, v_wins, v_rugs, v_avg_peak
    from public.caller_calls
   where caller_id = p_caller_id;

  if v_total = 0 then
    delete from public.caller_stats where caller_id = p_caller_id;
    return;
  end if;

  v_win_rate := (v_wins::numeric / v_total::numeric) * 100;
  v_rug_rate := (v_rugs::numeric / v_total::numeric) * 100;
  v_alpha := public.compute_alpha_score(v_win_rate, v_avg_peak, v_total, v_rug_rate);

  insert into public.caller_stats (caller_id, total_calls, win_rate, avg_peak_multiple, rug_rate, alpha_score, updated_at)
  values (p_caller_id, v_total, v_win_rate, v_avg_peak, v_rug_rate, v_alpha, now())
  on conflict (caller_id) do update set
    total_calls = excluded.total_calls,
    win_rate = excluded.win_rate,
    avg_peak_multiple = excluded.avg_peak_multiple,
    rug_rate = excluded.rug_rate,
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
    from public.caller_stats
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

drop policy if exists callers_public_read on public.callers;
create policy callers_public_read on public.callers for select to anon, authenticated using (true);

drop policy if exists caller_calls_public_read on public.caller_calls;
create policy caller_calls_public_read on public.caller_calls for select to anon, authenticated using (true);

drop policy if exists caller_stats_public_read on public.caller_stats;
create policy caller_stats_public_read on public.caller_stats for select to anon, authenticated using (true);

revoke insert, update, delete on public.callers from anon, authenticated;
revoke insert, update, delete on public.caller_calls from anon, authenticated;
revoke insert, update, delete on public.caller_stats from anon, authenticated;

-- Seed (idempotent: skip if any caller exists)
do $$
declare
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid;
begin
  if exists (select 1 from public.callers limit 1) then
    return;
  end if;

  insert into public.callers (handle, display_name, platform, avatar_url, profile_url, is_verified, bio)
  values
    ('solanawhale', 'Solana Whale', 'x', null, 'https://x.com/solanawhale', true, 'Solana memecoin caller'),
    ('degenradar', 'Degen Radar', 'x', null, 'https://x.com/degenradar', false, null),
    ('alphahive_tg', 'Alpha Hive', 'telegram', null, 'https://t.me/alphahive_tg', true, 'TG alpha desk'),
    ('mintwatch', 'Mint Watch', 'x', null, 'https://x.com/mintwatch', false, null),
    ('callbot_sol', 'CallBot SOL', 'telegram', null, 'https://t.me/callbot_sol', false, null),
    ('kolstack', 'KOL Stack', 'x', null, 'https://x.com/kolstack', true, 'Multi-chain KOL'),
    ('raidscout', 'Raid Scout', 'x', null, 'https://x.com/raidscout', false, null),
    ('chainpulse', 'Chain Pulse', 'telegram', null, 'https://t.me/chainpulse', false, null);

  select id into c1 from public.callers where handle = 'solanawhale';
  select id into c2 from public.callers where handle = 'degenradar';
  select id into c3 from public.callers where handle = 'alphahive_tg';
  select id into c4 from public.callers where handle = 'mintwatch';
  select id into c5 from public.callers where handle = 'callbot_sol';
  select id into c6 from public.callers where handle = 'kolstack';
  select id into c7 from public.callers where handle = 'raidscout';
  select id into c8 from public.callers where handle = 'chainpulse';

  insert into public.caller_calls (caller_id, token_ca, token_symbol, token_name, post_url, called_at, entry_mc, peak_mc, current_mc, is_win, is_rug, status)
  values
    (c1, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://x.com/solanawhale/status/1001', now() - interval '12 days', 42000, 218000, 165000, true, false, 'completed'),
    (c1, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC', 'USD Coin', 'https://x.com/solanawhale/status/1002', now() - interval '8 days', 890000000, 890000000, 890000000, false, false, 'completed'),
    (c2, 'So11111111111111111111111111111111111111112', 'SOL', 'Wrapped SOL', 'https://x.com/degenradar/status/2001', now() - interval '5 days', 120000000, 135000000, 128000000, false, false, 'completed'),
    (c2, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://x.com/degenradar/status/2002', now() - interval '2 days', 38000, 52000, 48000, false, false, 'tracking'),
    (c3, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://t.me/alphahive_tg/501', now() - interval '6 days', 40000, 96000, 88000, true, false, 'completed'),
    (c3, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP', 'Jupiter', 'https://t.me/alphahive_tg/502', now() - interval '3 days', 2100000000, 2450000000, 2300000000, false, false, 'tracking'),
    (c4, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK', 'Bonk', 'https://x.com/mintwatch/status/3001', now() - interval '10 days', 1800000000, 3600000000, 2100000000, true, false, 'completed'),
    (c4, '7GCihgDB8fe6KNjn2MYtkzHpP6YyEY9UHFz8qK5W5g8s', 'WIF', 'dogwifhat', 'https://x.com/mintwatch/status/3002', now() - interval '4 days', 900000000, 720000000, 650000000, false, false, 'completed'),
    (c5, 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', 'WIF', 'dogwifhat', 'https://t.me/callbot_sol/88', now() - interval '7 days', 850000000, 1700000000, 1200000000, true, false, 'completed'),
    (c6, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://x.com/kolstack/status/4001', now() - interval '1 day', 45000, 91000, 86000, true, false, 'tracking'),
    (c6, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP', 'Jupiter', 'https://x.com/kolstack/status/4002', now() - interval '15 days', 1900000000, 2200000000, 2050000000, false, false, 'completed'),
    (c7, 'So11111111111111111111111111111111111111112', 'SOL', 'SOL', 'https://x.com/raidscout/status/5001', now() - interval '20 hours', 125000000, 130000000, 127000000, false, false, 'tracking'),
    (c7, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://x.com/raidscout/status/5002', now() - interval '9 days', 35000, 42000, 28000, false, true, 'completed'),
    (c8, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK', 'Bonk', 'https://t.me/chainpulse/12', now() - interval '11 days', 1750000000, 2100000000, 1900000000, false, false, 'completed'),
    (c1, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP', 'Jupiter', 'https://x.com/solanawhale/status/1003', now() - interval '14 days', 2000000000, 4100000000, 2800000000, true, false, 'completed'),
    (c2, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK', 'Bonk', 'https://x.com/degenradar/status/2003', now() - interval '13 days', 1600000000, 3200000000, 2500000000, true, false, 'completed'),
    (c3, 'So11111111111111111111111111111111111111112', 'SOL', 'SOL', 'https://t.me/alphahive_tg/503', now() - interval '16 days', 110000000, 220000000, 180000000, true, false, 'completed'),
    (c5, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://t.me/callbot_sol/90', now() - interval '18 hours', 44000, 48000, 46000, false, false, 'tracking'),
    (c8, '63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx', 'RHIVE', 'RaidHive', 'https://t.me/chainpulse/15', now() - interval '45 minutes', 46000, 47000, 46500, false, false, 'tracking'),
    (c4, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'JUP', 'Jupiter', 'https://x.com/mintwatch/status/3003', now() - interval '22 days', 1850000000, 2000000000, 1750000000, false, false, 'completed'),
    (c6, 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK', 'Bonk', 'https://x.com/kolstack/status/4003', now() - interval '25 days', 1500000000, 4500000000, 3200000000, true, false, 'completed'),
    (c7, 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', 'WIF', 'WIF', 'https://x.com/raidscout/status/5003', now() - interval '30 days', 400000000, 800000000, 350000000, true, false, 'completed'),
    (c2, '7GCihgDB8fe6KNjn2MYtkzHpP6YyEY9UHFz8qK5W5g8s', 'EXAMPLE', 'Example Rug', 'https://x.com/degenradar/status/2004', now() - interval '28 days', 500000, 520000, 40000, false, true, 'completed'),
    (c5, 'So11111111111111111111111111111111111111112', 'SOL', 'SOL', 'https://t.me/callbot_sol/92', now() - interval '40 days', 100000000, 115000000, 108000000, false, false, 'completed'),
    (c8, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC', 'USDC', 'https://t.me/chainpulse/20', now() - interval '35 days', 30000000000, 30000000000, 30000000000, false, false, 'completed');

  perform public.refresh_caller_stats(c1);
  perform public.refresh_caller_stats(c2);
  perform public.refresh_caller_stats(c3);
  perform public.refresh_caller_stats(c4);
  perform public.refresh_caller_stats(c5);
  perform public.refresh_caller_stats(c6);
  perform public.refresh_caller_stats(c7);
  perform public.refresh_caller_stats(c8);
  perform public.refresh_all_caller_ranks();
end;
$$;