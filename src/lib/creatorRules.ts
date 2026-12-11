/** Bump when creator terms / rules change — clients must re-accept via POST /api/account/creator-rules. */
export const CREATOR_RULES_VERSION = "2025-12-10";

export function readCreatorRules(notes: Record<string, unknown>): {
  accepted: boolean;
  acceptedAt: string | null;
  version: string | null;
} {
  const acceptedAt =
    typeof notes.creatorRulesAcceptedAt === "string" ? notes.creatorRulesAcceptedAt : null;
  const version = typeof notes.creatorRulesVersion === "string" ? notes.creatorRulesVersion : null;
  const accepted = Boolean(acceptedAt && version === CREATOR_RULES_VERSION);
  return { accepted, acceptedAt, version };
}

export function creatorRulesAccepted(notes: Record<string, unknown>): boolean {
  return readCreatorRules(notes).accepted;
}