/** Public X avatar via Unavatar (no API key). Caller row may still set avatar_url override. */
export function xProfileAvatarUrl(handle: string): string {
  const clean = handle.trim().replace(/^@/, "");
  if (!clean) return "";
  return `https://unavatar.io/x/${encodeURIComponent(clean)}`;
}

export function resolveCallerAvatarUrl(handle: string, stored: string | null | undefined): string | null {
  const trimmed = stored?.trim();
  if (trimmed) return trimmed;
  const url = xProfileAvatarUrl(handle);
  return url || null;
}