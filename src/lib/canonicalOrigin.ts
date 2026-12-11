import { config } from "../config.js";

/** Public site origin for links (referrals, Telegram). Prefer www when apex redirects. */
export function canonicalPublicOrigin(): string {
  const raw = config.FRONTEND_ORIGIN.replace(/\/$/, "");
  if (/localhost|127\.0\.0\.1|lovable\.app/i.test(raw)) {
    return "https://www.raidhive.xyz";
  }
  try {
    const url = new URL(raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`);
    if (url.hostname.toLowerCase() === "raidhive.xyz") {
      url.hostname = "www.raidhive.xyz";
    }
    return url.origin;
  } catch {
    return "https://www.raidhive.xyz";
  }
}