import { HttpError } from "../config.js";

export function parseOptionalProjectUrl(raw?: string | null): string | null {
  if (raw == null) return null;
  const url = String(raw).trim();
  if (!url) return null;
  if (url.length > 2048 || !url.startsWith("https://")) {
    throw new HttpError(400, "Project link must be an https URL.");
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") throw new Error("not https");
  } catch {
    throw new HttpError(400, "Project link must be a valid https URL.");
  }
  return url;
}