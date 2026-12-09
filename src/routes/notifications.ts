import { Router } from "express";
import { z } from "zod";
import { parseBody, supabase, throwDb } from "../config.js";
import { currentUser, requireUser } from "../middleware/auth.js";

const router = Router();
router.use(requireUser);

const PreferencesSchema = z
  .object({
    email: z.boolean().optional(),
    push: z.boolean().optional(),
    bountyUpdates: z.boolean().optional(),
    /** @deprecated Use bountyUpdates */
    raidUpdates: z.boolean().optional(),
    payoutUpdates: z.boolean().optional(),
    campaignUpdates: z.boolean().optional(),
    marketing: z.boolean().optional(),
  })
  .strict();

const defaultPreferences = {
  email: true,
  push: true,
  bountyUpdates: true,
  payoutUpdates: true,
  campaignUpdates: true,
  marketing: false,
};

function normalizePreferences(stored: Record<string, boolean> | null | undefined): Record<string, boolean> {
  const merged = { ...defaultPreferences, ...(stored ?? {}) };
  if (stored?.raidUpdates !== undefined && stored.bountyUpdates === undefined) {
    merged.bountyUpdates = stored.raidUpdates;
  }
  return merged;
}

async function loadPreferences(userId: string): Promise<Record<string, boolean>> {
  const row = await supabase
    .from("profiles")
    .select("notification_preferences, ai_verification_notes")
    .eq("id", userId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load notification preferences");
  const stored = row.data?.notification_preferences as Record<string, boolean> | null;
  if (stored && typeof stored === "object") {
    return normalizePreferences(stored);
  }
  const notes = row.data?.ai_verification_notes as { notificationPreferences?: Record<string, boolean> } | null;
  if (notes?.notificationPreferences) {
    return normalizePreferences(notes.notificationPreferences);
  }
  return { ...defaultPreferences };
}

async function savePreferences(userId: string, prefs: Record<string, boolean>): Promise<Record<string, boolean>> {
  const incoming = { ...prefs };
  if (incoming.raidUpdates !== undefined && incoming.bountyUpdates === undefined) {
    incoming.bountyUpdates = incoming.raidUpdates;
  }
  delete incoming.raidUpdates;
  const merged = { ...(await loadPreferences(userId)), ...incoming };
  const primary = await supabase
    .from("profiles")
    .update({ notification_preferences: merged })
    .eq("id", userId)
    .select("notification_preferences")
    .maybeSingle();

  if (primary.error && primary.error.message.includes("notification_preferences")) {
    const notesRow = await supabase.from("profiles").select("ai_verification_notes").eq("id", userId).maybeSingle();
    if (notesRow.error) throwDb(notesRow.error, "load profile notes");
    const prior = (notesRow.data?.ai_verification_notes ?? {}) as Record<string, unknown>;
    const fallback = await supabase
      .from("profiles")
      .update({
        ai_verification_notes: { ...prior, notificationPreferences: merged },
      })
      .eq("id", userId)
      .select("ai_verification_notes")
      .maybeSingle();
    if (fallback.error) throwDb(fallback.error, "save notification preferences");
    return merged;
  }

  if (primary.error) throwDb(primary.error, "save notification preferences");
  return (primary.data?.notification_preferences as Record<string, boolean>) ?? merged;
}

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
  href?: string;
};

router.get("/", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const items: NotificationItem[] = [];

    const [payouts, submissions, campaigns] = await Promise.all([
      supabase
        .from("payout_requests")
        .select("id, status, created_at, net_amount_usdc")
        .eq("user_id", user.id)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(20),
      supabase
        .from("submissions")
        .select("id, status, created_at, campaign_id, earned_usdc")
        .eq("raider_id", user.id)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(30),
      supabase
        .from("campaigns")
        .select("id, project_name, status, ends_at, created_at")
        .eq("founder_id", user.id)
        .in("status", ["awaiting_deposit", "active", "pending_admin_review"])
        .gte("created_at", since)
        .limit(20),
    ]);

    if (payouts.error) throwDb(payouts.error, "load payout notifications");
    if (submissions.error) throwDb(submissions.error, "load submission notifications");
    if (campaigns.error) throwDb(campaigns.error, "load campaign notifications");

    for (const row of payouts.data ?? []) {
      if (row.status === "queued") {
        items.push({
          id: `payout:${row.id}`,
          type: "payout_queued",
          title: "Payout queued",
          body: "Your USDC withdrawal is waiting for processing.",
          read: false,
          createdAt: row.created_at as string,
        });
      } else if (row.status === "paid") {
        items.push({
          id: `payout:${row.id}:paid`,
          type: "payout_paid",
          title: "Payout sent",
          body: `Your payout of ${row.net_amount_usdc} USDC was processed.`,
          read: false,
          createdAt: row.created_at as string,
        });
      } else if (row.status === "rejected") {
        items.push({
          id: `payout:${row.id}:rejected`,
          type: "payout_rejected",
          title: "Payout not completed",
          body: "A payout request was rejected. Check details on your wallet page.",
          read: false,
          createdAt: row.created_at as string,
        });
      }
    }

    for (const row of submissions.data ?? []) {
      const bountyHref = `/bounties/${row.campaign_id}`;
      if (row.status === "verified") {
        items.push({
          id: `submission:${row.id}:verified`,
          type: "bounty_verified",
          title: "Bounty approved",
          body: "Your submission passed review and is in the vesting window.",
          read: false,
          createdAt: row.created_at as string,
          href: bountyHref,
        });
      } else if (row.status === "rejected") {
        items.push({
          id: `submission:${row.id}:rejected`,
          type: "bounty_rejected",
          title: "Bounty not approved",
          body: "Your submission was rejected. You can resubmit if the pool is still active.",
          read: false,
          createdAt: row.created_at as string,
          href: bountyHref,
        });
      }
    }

    for (const row of campaigns.data ?? []) {
      if (row.status === "awaiting_deposit") {
        items.push({
          id: `campaign:${row.id}:deposit`,
          type: "campaign_awaiting_deposit",
          title: "Finish bounty pool funding",
          body: `Complete the USDC deposit for ${row.project_name ?? "your bounty pool"}.`,
          read: false,
          createdAt: row.created_at as string,
          href: `/founder/campaigns/${row.id}/deposit`,
        });
      } else if (row.status === "pending_admin_review") {
        items.push({
          id: `campaign:${row.id}:review`,
          type: "campaign_pending_admin_review",
          title: "Compliance review in progress",
          body: `RaidHive is reviewing ${row.project_name ?? "your bounty pool"} before you can deposit.`,
          read: false,
          createdAt: row.created_at as string,
        });
      }
    }

    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    res.json({ ok: true, notifications: items, unreadCount: items.length });
  } catch (error) {
    next(error);
  }
});

router.get("/preferences", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const preferences = await loadPreferences(user.id);
    res.json({ ok: true, preferences });
  } catch (error) {
    next(error);
  }
});

router.post("/preferences", async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(PreferencesSchema, req.body ?? {});
    const preferences = await savePreferences(user.id, body);
    res.json({ ok: true, preferences });
  } catch (error) {
    next(error);
  }
});

router.post("/read-all", async (req, res, next) => {
  try {
    currentUser(req);
    res.json({ ok: true, read: true });
  } catch (error) {
    next(error);
  }
});

router.patch("/:id/read", async (req, res, next) => {
  try {
    res.json({ ok: true, id: req.params.id, read: true });
  } catch (error) {
    next(error);
  }
});

export default router;