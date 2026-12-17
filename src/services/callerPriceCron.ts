/**
 * no-birdeye: caller price/peak refresh runs on its own background schedule (default every 15 min,
 * CALLER_PRICE_REFRESH_MINUTES), separate from the 5-minute maintenance cron so a slow, rate-limited
 * GeckoTerminal pass never delays escrow / ads / campaign maintenance. One pass at a time.
 * Public page loads never call DexScreener / GeckoTerminal / Jupiter / Helius for caller prices.
 */
import { config } from "../config.js";
import { reconcileCallerCallPrices, updateTrackingCallerCalls } from "./callerCallTracking.js";
import { geckoTerminalStats } from "./geckoTerminal.js";

export { updateTrackingCallerCalls };

let running = false;
let lastStartedAt = 0;

export function callerPriceRefreshRunning(): boolean {
  return running;
}

/** Called every minute by node-cron; starts a pass when the interval has elapsed and none is running. */
export async function maybeRunCallerPriceRefresh(): Promise<void> {
  if (running) return;
  const everyMs = config.CALLER_PRICE_REFRESH_MINUTES * 60_000;
  if (Date.now() - lastStartedAt < everyMs) return;
  running = true;
  lastStartedAt = Date.now();
  const gtBefore = geckoTerminalStats.requests;
  try {
    const result = await reconcileCallerCallPrices({ maxAgeDays: 365 });
    const secs = Math.round((Date.now() - lastStartedAt) / 1000);
    console.log(
      "[callers] price refresh: updated " + result.updated +
        ", chartPeaks " + result.chartPeaks +
        ", chartPeakRefreshed " + result.chartPeakRefreshed +
        ", chartDeferred " + result.chartDeferred +
        ", entryRebased " + result.entryRebased +
        ", errors " + result.errors +
        ", geckoterminal requests " + (geckoTerminalStats.requests - gtBefore) +
        " (429s total " + geckoTerminalStats.rateLimited + "), " + secs + "s",
    );
  } catch (error) {
    console.error("[callers] price refresh failed", error);
  } finally {
    running = false;
  }
}

/** One-shot repair (CALLER_REPAIR_POOL_MC=true at boot) shares the same lock as the scheduled pass. */
export async function runCallerRepairPass(maxAgeDays: number) {
  while (running) await new Promise((r) => setTimeout(r, 5_000));
  running = true;
  lastStartedAt = Date.now();
  try {
    return await reconcileCallerCallPrices({ repairPoolMc: true, maxAgeDays });
  } finally {
    running = false;
  }
}
