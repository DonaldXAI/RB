import { Router } from "express";
import { z } from "zod";
import { asUsdc, HttpError, parseParams, supabase, throwDb } from "../config.js";
import { BOUNTY_CATEGORY_LABELS, isBountyCategory } from "../lib/bountyCategories.js";
import { mapReputation, reputationColumns } from "../lib/reputation.js";

const router = Router();

const Handle = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((value) => value.replace(/^@/, "").toLowerCase());

const historyLimit = z.coerce.number().int().min(1).max(50).default(30);

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function resolveProjectFounder(
  handle: string,
): Promise<{ founderId: string | null; projectName: string | null }> {
  const byHandle = await supabase
    .from("campaigns")
    .select("founder_id, project_name")
    .ilike("project_handle", handle)
    .in("status", ["active", "paused", "completed", "expired"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (byHandle.error) throwDb(byHandle.error, "load project by handle");

  if (byHandle.data?.founder_id) {
    return {
      founderId: byHandle.data.founder_id as string,
      projectName: (byHandle.data.project_name as string | null) ?? null,
    };
  }

  const camps = await supabase
    .from("campaigns")
    .select("founder_id, project_name, project_handle")
    .in("status", ["active", "paused", "completed", "expired"])
    .order("created_at", { ascending: false })
    .limit(300);
  if (camps.error) throwDb(camps.error, "load campaigns for handle");
  const match = (camps.data ?? []).find((row) => {
    const named = row.project_name ? slugify(String(row.project_name)) : "";
    const stored = row.project_handle ? String(row.project_handle).toLowerCase() : "";
    return named === handle || stored === handle;
  });
  if (match) {
    return {
      founderId: match.founder_id as string,
      projectName: (match.project_name as string | null) ?? null,
    };
  }

  const profile = await supabase
    .from("profiles")
    .select("id, display_name, x_username")
    .ilike("x_username", handle)
    .limit(1)
    .maybeSingle();
  if (profile.error) throwDb(profile.error, "load founder by x username");
  if (profile.data) {
    return {
      founderId: profile.data.id as string,
      projectName: (profile.data.display_name as string | null) ?? (profile.data.x_username as string | null) ?? handle,
    };
  }

  return { founderId: null, projectName: null };
}

/** Public verified-work timeline for /project/:handle pages. */
router.get("/:handle/history", async (req, res, next) => {
  try {
    const handle = parseParams(Handle, req.params.handle);
    const limit = historyLimit.parse(req.query.limit ?? 30);
    const { founderId, projectName } = await resolveProjectFounder(handle);

    if (!founderId) {
      if (handle === "raidhive") {
        res.json({
          ok: true,
          handle,
          projectName: "RaidHive",
          platform: true,
          history: [],
        });
        return;
      }
      throw new HttpError(404, "Project not found");
    }

    const rows = await supabase
      .from("submissions")
      .select(
        "id, action_type, earned_usdc, created_at, campaigns!inner(id, founder_id, project_name, project_handle)",
      )
      .eq("status", "verified")
      .eq("campaigns.founder_id", founderId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (rows.error) throwDb(rows.error, "load project history");

    res.json({
      ok: true,
      handle,
      projectName,
      history: (rows.data ?? []).map((row) => {
        const cat = String(row.action_type ?? "");
        return {
          submissionId: row.id,
          bountyCategory: cat,
          categoryLabel: isBountyCategory(cat) ? BOUNTY_CATEGORY_LABELS[cat] : cat,
          earnedUsdc: asUsdc(row.earned_usdc),
          createdAt: row.created_at,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:handle/reputation", async (req, res, next) => {
  try {
    const handle = parseParams(Handle, req.params.handle);
    const { founderId, projectName: resolvedName } = await resolveProjectFounder(handle);

    if (!founderId) {
      if (handle === "raidhive") {
        res.json({
          ok: true,
          handle,
          projectName: "RaidHive",
          platform: true,
          reputation: null,
          campaigns: [],
        });
        return;
      }
      throw new HttpError(404, "Project not found");
    }

    const profile = await supabase.from("profiles").select(reputationColumns).eq("id", founderId).maybeSingle();
    if (profile.error) throwDb(profile.error, "load founder reputation");
    if (!profile.data) throw new HttpError(404, "Project not found");

    const activeCampaigns = await supabase
      .from("campaigns")
      .select("id, status, project_name, total_budget_usdc, remaining_budget_usdc, ends_at")
      .eq("founder_id", founderId)
      .in("status", ["active", "paused", "completed", "expired"])
      .order("created_at", { ascending: false })
      .limit(20);
    if (activeCampaigns.error) throwDb(activeCampaigns.error, "load founder campaigns");

    res.json({
      ok: true,
      handle,
      projectName: resolvedName ?? activeCampaigns.data?.[0]?.project_name ?? null,
      reputation: mapReputation(profile.data as Record<string, unknown>),
      campaigns: (activeCampaigns.data ?? []).map((row) => ({
        campaignId: row.id,
        status: row.status,
        projectName: row.project_name ?? null,
        totalBudgetUsdc: asUsdc(row.total_budget_usdc),
        remainingBudgetUsdc: asUsdc(row.remaining_budget_usdc),
        endsAt: row.ends_at,
      })),
    });
  } catch (error) {
    next(error);
  }
});

export default router;