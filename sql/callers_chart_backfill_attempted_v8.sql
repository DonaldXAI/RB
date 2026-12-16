-- One-shot Birdeye OHLCV backfill marker (avoids re-charting flat rows every cron tick).
alter table public.caller_calls
  add column if not exists chart_backfill_attempted_at timestamptz;

comment on column public.caller_calls.chart_backfill_attempted_at is
  'Set when Birdeye mcap OHLCV returns an entry for this call; flat peak=entry rows retry until then unless repair/fake peak/placeholder.';