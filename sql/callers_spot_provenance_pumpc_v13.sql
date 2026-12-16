-- v13 (fixed9): spot-MC provenance for untracked calls + PUMPC re-chart.
-- Run BEFORE deploying the fixed9 backend (the code writes the new spot_mc_* columns when they exist).
-- Safe to re-run. Does NOT write any entry or peak price.

-- 1) Where a spot (today) MC on an unpriced call came from. The API shows a spot MC only when this is set.
alter table public.caller_calls
  add column if not exists spot_mc_source text,
  add column if not exists spot_mc_at timestamptz,
  add column if not exists spot_mc_pair_address text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'caller_calls_spot_mc_source_check'
       and conrelid = 'public.caller_calls'::regclass
  ) then
    alter table public.caller_calls
      add constraint caller_calls_spot_mc_source_check
      check (spot_mc_source is null or spot_mc_source in ('dexscreener', 'birdeye'));
  end if;
end $$;

comment on column public.caller_calls.spot_mc_source is
  'fixed9: source of current_mc on an unpriced (untracked) call: dexscreener | birdeye. Null = no verified spot market; current_mc is then 0 and not shown.';
comment on column public.caller_calls.spot_mc_at is 'fixed9: when the spot current_mc was observed.';
comment on column public.caller_calls.spot_mc_pair_address is 'fixed9: pair the spot current_mc came from (base side = this mint).';

-- 2) Unpriced calls: clear stale current_mc (e.g. max 0.77, Vibed HNRQ placeholder 1) and pair_address values
--    that belong to OTHER tokens (46XS2F… = WONDER, 12y22N… = BEAT 3yEaii, H9kmtg… = HAMX, 7QGTzq… = Vibed 3maK8…).
--    The next reconcile pass (every 5 min) re-sets current + pair only from a verified market for the row's own mint
--    (TRANSLAN gets its DexScreener meteoradbc pair 3NKib1… and ~$22.8k back).
update public.caller_calls
   set current_mc = 0,
       pair_address = null,
       spot_mc_source = null,
       spot_mc_at = null,
       spot_mc_pair_address = null
 where is_demo = false
   and entry_mc <= 2;

-- 3) PUMPC: pair 39aiZV… is the dead pump.fun bonding-curve pair whose frozen MC (22,734) became the stored entry.
--    Drop it and force one immediate Birdeye re-chart (the fixed9 mismatch rule then replaces the entry with
--    Birdeye's call-time open). Entry/peak are NOT edited here.
update public.caller_calls
   set pair_address = null,
       chart_backfill_attempted_at = null
 where is_demo = false
   and token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc';

-- Check after deploy + one reconcile pass:
-- select token_symbol, entry_mc, peak_mc, current_mc, tracking_status, is_rug, pair_address, spot_mc_source, spot_mc_at,
--        chart_backfill_attempted_at
--   from public.caller_calls
--  where token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc' or entry_mc <= 2
--  order by called_at desc;
