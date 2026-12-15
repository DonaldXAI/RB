/**
 * Production reconcile (Render shell): node dist/cli/reconcileCallerPricesCli.js
 * Env: CALLER_REPAIR_POOL_MC=true, CALLER_RECONCILE_MAX_DAYS=365
 */
import "dotenv/config";
import { reconcileCallerCallPrices } from "../services/callerCallTracking.js";

const maxAgeDays = Number(process.env.CALLER_RECONCILE_MAX_DAYS ?? 365);
const repairPoolMc = process.env.CALLER_REPAIR_POOL_MC === "true";

const result = await reconcileCallerCallPrices({ maxAgeDays, repairPoolMc });
console.log(JSON.stringify(result, null, 2));
process.exit(0);