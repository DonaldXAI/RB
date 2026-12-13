import { HttpError } from "../../config.js";

const BLOCK_PATTERNS: RegExp[] = [
  /@[\w]{2,}/i,
  /t\.me\//i,
  /telegram\.me\//i,
  /discord\.gg\//i,
  /discord\.com\/invite/i,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i,
  /\b\+?\d[\d\s().-]{8,}\d\b/,
];

export function containsOffPlatformContact(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  return BLOCK_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function assertNoOffPlatformContact(text: string, label = "Message"): void {
  if (containsOffPlatformContact(text)) {
    throw new HttpError(400, `${label} cannot include handles, chat invites, email, or phone numbers`);
  }
}