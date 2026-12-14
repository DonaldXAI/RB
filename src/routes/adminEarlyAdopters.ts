import { Router } from "express";
import { z } from "zod";
import { HttpError, parseBody, parseParams, supabase, throwDb } from "../config.js";
import { requireAdmin } from "../middleware/adminAuth.js";
import { logAdminAction } from "../middleware/audit.js";
import { EA_REAPPLY_DAYS } from "../lib/earlyAdopters/constants.js";

const router = Router();
router.use(requireAdmin);

const AppId = z.string().uuid();

router.get("/applications", async (req, res, next) => {
  try {
    const status = (req.query.status as string) ?? "pending";
    const rows = await supabase
      .from("ea_applications")
      .select("*")
      .eq("status", status)
      .order("rhive_usd_at_apply", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: true })
      .limit(50);
    if (rows.error) {
      const msg = rows.error.message.toLowerCase();
      if (msg.includes("rhive_usd_at_apply")) {
        const fallback = await supabase
          .from("ea_applications")
          .select("*")
          .eq("status", status)
          .order("created_at", { ascending: false })
          .limit(50);
        if (fallback.error) throwDb(fallback.error, "list ea applications");
        await logAdminAction(req, "ea.applications.list", "ea_application", "list", {
          status,
          count: fallback.data?.length ?? 0,
        });
        res.json({ ok: true, applications: fallback.data ?? [] });
        return;
      }
      throwDb(rows.error, "list ea applications");
    }
    await logAdminAction(req, "ea.applications.list", "ea_application", "list", { status, count: rows.data?.length ?? 0 });
    res.json({ ok: true, applications: rows.data ?? [] });
  } catch (error) {
    next(error);
  }
});

router.post("/applications/:applicationId/review", async (req, res, next) => {
  try {
    const applicationId = parseParams(AppId, req.params.applicationId);
    const body = parseBody(
      z
        .object({
          decision: z.enum(["approve", "reject"]),
          reason: z.string().trim().max(500).optional(),
        })
        .strict(),
      req.body,
    );

    const app = await supabase.from("ea_applications").select("*").eq("id", applicationId).maybeSingle();
    if (!app.data) throw new HttpError(404, "Application not found");
    if (app.data.status !== "pending") throw new HttpError(409, "Application is not pending");

  if (body.decision === "approve") {
      await supabase
        .from("ea_applications")
        .update({
          status: "approved",
          reviewed_at: new Date().toISOString(),
          rejection_reason: null,
        })
        .eq("id", applicationId);

      await supabase.from("ea_tester_profiles").upsert(
        {
          user_id: app.data.user_id,
          niches: app.data.niches,
          devices: app.data.devices,
          is_available: true,
        },
        { onConflict: "user_id" },
      );
    } else {
      const reapplyAfter = new Date(Date.now() + EA_REAPPLY_DAYS * 24 * 60 * 60 * 1000).toISOString();
      await supabase
        .from("ea_applications")
        .update({
          status: "rejected",
          reviewed_at: new Date().toISOString(),
          rejection_reason: body.reason ?? "Rejected",
          reapply_after: reapplyAfter,
        })
        .eq("id", applicationId);
    }

    await logAdminAction(req, "ea.application.review", "ea_application", applicationId, body);
    res.json({ ok: true, decision: body.decision });
  } catch (error) {
    next(error);
  }
});

router.post("/reports/:inviteId/override", async (req, res, next) => {
  try {
    const inviteId = parseParams(AppId, req.params.inviteId);
    const body = parseBody(z.object({ decision: z.enum(["approve", "reject"]) }).strict(), req.body);
    const report = await supabase.from("ea_reports").select("*").eq("invite_id", inviteId).maybeSingle();
    if (!report.data) throw new HttpError(404, "Report not found");

    const approved = body.decision === "approve";
    await supabase
      .from("ea_reports")
      .update({
        status: approved ? "approved" : "rejected",
        admin_override: approved ? "approved" : "rejected",
        founder_decided_at: new Date().toISOString(),
      })
      .eq("invite_id", inviteId);
    await supabase
      .from("ea_invites")
      .update({ status: approved ? "approved" : "rejected", completed_at: approved ? new Date().toISOString() : null })
      .eq("id", inviteId);

    await logAdminAction(req, "ea.report.override", "ea_invite", inviteId, body);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

export default router;