-- Weekly $RHIVE buyback & burn receipts (admin/service inserts, cron broadcasts to Telegram).
create table if not exists public.rhive_buyback_receipts (
  id uuid primary key default gen_random_uuid(),
  period_start timestamptz not null,
  period_end timestamptz not null,
  raidhive_revenue_usdc numeric not null check (raidhive_revenue_usdc >= 0),
  rhive_bought_back numeric not null check (rhive_bought_back >= 0),
  rhive_burned numeric not null check (rhive_burned >= 0),
  burn_tx_signature text not null,
  telegram_sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists rhive_buyback_receipts_pending_idx
  on public.rhive_buyback_receipts (telegram_sent_at, period_end);

alter table public.rhive_buyback_receipts enable row level security;