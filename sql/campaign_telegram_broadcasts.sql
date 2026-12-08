-- Idempotency flags for RaidHive Telegram channel broadcasts (service role only updates).
alter table public.campaigns add column if not exists tg_funded_broadcast_at timestamptz;
alter table public.campaigns add column if not exists tg_low_budget_broadcast_at timestamptz;
alter table public.campaigns add column if not exists tg_completed_broadcast_at timestamptz;