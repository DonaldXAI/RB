import { config, HttpError } from "../config.js";
import { callerAlphaProForProfile } from "./callerAlpha.js";

export const CALLER_FEED_DELAY_MS = config.RHIVE_CALLER_FEED_DELAY_MINUTES * 60 * 1000;

export async function callerAlphaForRequest(profileId: string | undefined): Promise<{
  alphaPro: boolean;
  tokenBalance: number;
}> {
  if (!profileId) return { alphaPro: false, tokenBalance: 0 };
  const row = await callerAlphaProForProfile(profileId);
  return { alphaPro: row.alphaPro, tokenBalance: row.tokenBalance };
}

export function assertCallersModule(): void {
  if (!config.callersModuleEnabled) {
    throw new HttpError(503, "Callers module is not enabled");
  }
}