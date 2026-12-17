/** Pump.fun and some launchpads use 43–45 char mint strings. */
const BASE58_CA = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/;

export function isValidSolanaMint(ca: string): boolean {
  return BASE58_CA.test(ca.trim());
}