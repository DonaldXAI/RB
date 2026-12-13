const VISIBLE_MIN = 2;
const VISIBLE_DEFAULT = 3;
const VISIBLE_MAX = 3;

function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

/** Public listings: show first 2–3 chars, rest asterisks (anti-scrape). */
export function maskPublicUsername(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const s = normalizeUsername(raw);
  if (!s) return null;

  const visible =
    s.length <= VISIBLE_MIN ? s.length : Math.min(VISIBLE_DEFAULT, VISIBLE_MAX, s.length - 1);
  if (visible <= 0) return "*";

  const prefix = s.slice(0, visible);
  const hidden = Math.max(s.length - visible, 3);
  return `${prefix}${"*".repeat(hidden)}`;
}

export function maskPublicDisplayName(
  displayName: string | null | undefined,
  xUsername: string | null | undefined,
): string | null {
  if (displayName == null || !String(displayName).trim()) return null;
  const dn = String(displayName).trim();
  const handle = xUsername ? normalizeUsername(xUsername).toLowerCase() : "";
  if (handle && dn.toLowerCase().replace(/^@+/, "") === handle) {
    return maskPublicUsername(dn);
  }
  if (dn.length <= VISIBLE_MAX) {
    return maskPublicUsername(dn);
  }
  return maskPublicUsername(dn);
}