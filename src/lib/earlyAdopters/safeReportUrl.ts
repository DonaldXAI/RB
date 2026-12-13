import { HttpError } from "../../config.js";

const MAX_URL_LEN = 2048;

/** HTTPS report attachments only — no userinfo, no non-http(s) schemes. */
export function assertSafeReportUrls(urls: string[]): void {
  for (const raw of urls) {
    if (raw.length > MAX_URL_LEN) {
      throw new HttpError(400, "Screenshot URL is too long");
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new HttpError(400, "Invalid screenshot URL");
    }
    if (parsed.protocol !== "https:") {
      throw new HttpError(400, "Screenshot URLs must use https");
    }
    if (parsed.username || parsed.password) {
      throw new HttpError(400, "Screenshot URL cannot include credentials");
    }
  }
}