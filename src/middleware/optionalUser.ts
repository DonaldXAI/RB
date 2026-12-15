import type { NextFunction, Request, Response } from "express";
import { supabase } from "../config.js";

export async function attachOptionalUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!token) {
    next();
    return;
  }
  const { data } = await supabase.auth.getUser(token);
  if (data.user) {
    req.user = { id: data.user.id, email: data.user.email ?? null };
  }
  next();
}