/** Canonical admin SIWS request line — must match the HTTP call being signed. */
export function adminRequestBinding(method: string, originalUrl: string): string {
  const path = originalUrl.split("#")[0] ?? originalUrl;
  return `${method.toUpperCase()} ${path}`;
}

export const ADMIN_SIGN_IN_URI = "https://www.raidhive.xyz/admin";

export function buildAdminSignMessage(input: {
  nonce: string;
  issuedAt: string;
  requestLine: string;
}): string {
  return [
    "RaidHive Admin",
    `Nonce: ${input.nonce}`,
    `Issued At: ${input.issuedAt}`,
    `URI: ${ADMIN_SIGN_IN_URI}`,
    `Request: ${input.requestLine}`,
  ].join("\n");
}

export function readRequestLineFromAdminMessage(message: string): string | null {
  const match = message.match(/^Request:\s*(.+)$/m);
  const line = match?.[1]?.trim();
  return line && line.length > 0 && line.length <= 512 ? line : null;
}