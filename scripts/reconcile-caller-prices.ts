/**
 * One-shot DexScreener reconcile for all published calls (needs .env / Render secrets locally).
 *   npx tsx scripts/reconcile-caller-prices.ts
 */
import "dotenv/config";
import { reconcileCallerCallPrices } from "../src/services/callerCallTracking.js";

const maxAgeDays = Number(process.env.CALLER_RECONCILE_MAX_DAYS ?? 90);
const repairPoolMc = process.env.CALLER_REPAIR_POOL_MC === "true";

const result = await reconcileCallerCallPrices({ maxAgeDays, repairPoolMc });
console.log(JSON.stringify(result, null, 2));