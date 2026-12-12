import { HttpError } from "../config.js";

/** Optional launch/ad ticker → stored uppercase without `$` (e.g. RHIVE). */
export function parseOptionalPromoTicker(raw?: string | null): string | null {
  if (raw == null) return null;
  const t = String(raw).trim().replace(/^\$/, "");
  if (!t) return null;
  if (!/^[A-Za-z0-9]{2,12}$/.test(t)) {
    throw new HttpError(400, "Promo ticker must be 2–12 letters or numbers (optional $ prefix).");
  }
  return t.toUpperCase();
}

export function dollarTickerLabel(stored: string | null | undefined): string | null {
  if (!stored?.trim()) return null;
  return `$${stored.trim().toUpperCase()}`;
}