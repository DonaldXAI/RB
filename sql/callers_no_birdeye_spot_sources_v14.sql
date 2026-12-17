-- v14 (no-birdeye): allow the new spot-MC sources on caller_calls.spot_mc_source.
-- The backend no longer uses Birdeye. Spot (today) MC on an unpriced call now comes from DexScreener, or from the
-- Jupiter Price API (backup) x on-chain supply. 'birdeye' stays allowed so existing rows remain valid.
-- 'geckoterminal' is allowed for future use (not written by this backend version).
-- Safe to re-run. Does NOT change any price, entry, peak or row.
-- Order: run BEFORE or right after deploying the no-birdeye backend. If it is not run, the backend still works:
-- rows that would get a Jupiter spot MC are written with no spot MC instead (shown as "MC not verified").

alter table public.caller_calls
  drop constraint if exists caller_calls_spot_mc_source_check;

alter table public.caller_calls
  add constraint caller_calls_spot_mc_source_check
  check (spot_mc_source is null or spot_mc_source in ('dexscreener', 'jupiter', 'geckoterminal', 'birdeye'));

comment on column public.caller_calls.spot_mc_source is
  'Source of current_mc on an unpriced (untracked) call: dexscreener | jupiter (no-birdeye) | birdeye (legacy rows). Null = no verified spot market; current_mc is then 0 and not shown.';

-- Check:
-- select pg_get_constraintdef(oid) from pg_constraint where conname = 'caller_calls_spot_mc_source_check';
