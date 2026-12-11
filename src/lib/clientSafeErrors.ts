/** User-safe on-chain verify messages — never forward RPC/stack text to clients. */
export function safeOnChainVerifyError(raw: string | undefined, fallback: string): string {
  if (!raw?.trim()) return fallback;
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (lower.includes("not found") || lower.includes("not finalized")) {
    return "Transaction not found or not finalized yet. Wait a minute and try again.";
  }
  if (lower.includes("failed on-chain") || lower.includes("transaction failed")) {
    return "Transaction failed on-chain.";
  }
  if (
    lower.includes("rpc") ||
    lower.includes("fetch failed") ||
    lower.includes("econn") ||
    lower.includes("timeout") ||
    lower.includes("403") ||
    lower.includes("401") ||
    text.includes("http")
  ) {
    return fallback;
  }
  if (text.length > 160) return fallback;
  return text;
}

const DEPOSIT_RECOVERY_KEYS = new Set([
  "campaignId",
  "stillAwaitingDeposit",
  "defaultVerifyMode",
  "hint",
  "txCheckPath",
  "retryVerifyAllowed",
]);

/** Strip ops fields from HttpError.details before JSON responses. */
export function sanitizeClientRecovery(details: unknown): Record<string, unknown> | undefined {
  if (!details || typeof details !== "object" || Array.isArray(details)) return undefined;
  const input = details as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of DEPOSIT_RECOVERY_KEYS) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}