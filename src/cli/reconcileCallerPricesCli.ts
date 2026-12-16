/**
 * Production reconcile (Render shell): node dist/cli/reconcileCallerPricesCli.js
 * Env: CALLER_REPAIR_POOL_MC=true, CALLER_RECONCILE_MAX_DAYS=365
 * fixed9: CALLER_REPAIR_CAS=<mint>[,<mint>...] limits the pass to those mints (targeted re-chart).
 *   PUMPC: CALLER_REPAIR_POOL_MC=true CALLER_REPAIR_CAS=tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc node dist/cli/reconcileCallerPricesCli.js
 */
import "dotenv/config";
import { reconcileCallerCallPrices } from "../services/callerCallTracking.js";

const maxAgeDays = Number(process.env.CALLER_RECONCILE_MAX_DAYS ?? 365);
const repairPoolMc = process.env.CALLER_REPAIR_POOL_MC === "true";

const tokenCas = (process.env.CALLER_REPAIR_CAS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const result = await reconcileCallerCallPrices({
  maxAgeDays,
  repairPoolMc,
  tokenCas: tokenCas.length ? tokenCas : undefined,
});
console.log(JSON.stringify(result, null, 2));
process.exit(0);