-- v13b (fixed9) — OPTIONAL. Run ONLY if, after deploying fixed9 and running the targeted PUMPC repair
-- (CALLER_REPAIR_POOL_MC=true CALLER_REPAIR_CAS=tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc), the PUMPC rows
-- STILL show entry_mc = 22734. That means Birdeye returned no OHLCV for the mint, so there is no verified
-- call-time entry.
--
-- Why 22,734 is not a call-time price: it is the market cap of DexScreener's pump.fun bonding-curve pair 39aiZV…,
-- frozen since the token graduated (pumpswap pool G6atVU… created 15 Dec 15:09 UTC). The 6 calls were posted
-- 15:38–17:37 UTC, when DexScreener's 24h price change implies ~160k–240k MC, and Birdeye's chart gave 195,950 on
-- 15 Dec. So "4.59× from 22,734" was never real.
--
-- This marks the rows UNPRICED (the codebase's placeholder entry = 1 → "MC not verified", untracked, excluded
-- from stats) instead of showing a false entry. It does not invent a price. The reconcile pass fills a real
-- entry automatically if Birdeye OHLCV becomes available.

update public.caller_calls
   set entry_mc = 1,
       peak_mc = 1,
       current_mc = 0,
       is_win = false,
       is_rug = false,
       win_eligible_since = null,
       tracking_status = 'untracked',
       chart_backfill_attempted_at = null
 where is_demo = false
   and token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc'
   and entry_mc = 22734;

do $$
declare r record;
begin
  for r in select distinct caller_id from public.caller_calls
            where token_ca = 'tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc' and is_demo = false
  loop
    perform public.refresh_caller_stats(r.caller_id);
  end loop;
end $$;
select public.refresh_all_caller_ranks();
