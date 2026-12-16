import { supabase, throwDb } from "../config.js";

export async function refreshCallerStatsDb(callerId: string): Promise<void> {
  const row = await supabase.rpc("refresh_caller_stats", { p_caller_id: callerId });
  if (row.error) throwDb(row.error, "refresh caller stats");
}

export async function refreshAllCallerRanksDb(): Promise<void> {
  const row = await supabase.rpc("refresh_all_caller_ranks");
  if (row.error) throwDb(row.error, "refresh caller ranks");
}

export function computePeakMultiple(entryMc: number, peakMc: number): number {
  if (!Number.isFinite(entryMc) || entryMc <= 0) return 0;
  return peakMc / entryMc;
}

export function evaluateCallFlags(input: {
  entryMc: number;
  peakMc: number;
  currentMc: number;
  calledAt: Date;
  now?: Date;
}): { isWin: boolean; isRug: boolean; status: "tracking" | "completed" } {
  const now = input.now ?? new Date();
  const multiple = computePeakMultiple(input.entryMc, input.peakMc);
  const isWin = multiple >= 2;
  const minutesSince = (now.getTime() - input.calledAt.getTime()) / 60_000;
  const rugWindow = minutesSince <= 60;
  const isRug = rugWindow && input.currentMc <= input.entryMc * 0.15;
  const ageDays = (now.getTime() - input.calledAt.getTime()) / (24 * 60 * 60 * 1000);
  const status = ageDays >= 7 ? "completed" : "tracking";
  return { isWin, isRug, status };
}