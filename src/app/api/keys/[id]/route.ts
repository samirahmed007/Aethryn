import { db } from "@/db";
import { apiKeys } from "@/db/schema";
import { eq } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

export const PATCH = wrap<{ id: string }>(async (req, { id }) => {
  const b = await req.json();
  const set: Record<string, unknown> = {};
  if ("enabled" in b) set.enabled = !!b.enabled;
  if ("name" in b) set.name = String(b.name);
  if ("allowedModels" in b) set.allowedModels = String(b.allowedModels ?? "");
  if ("blockedModels" in b) set.blockedModels = String(b.blockedModels ?? "");
  if ("rpmLimit" in b) set.rpmLimit = Math.max(0, Number(b.rpmLimit) || 0);
  if ("dailyTokenLimit" in b) set.dailyTokenLimit = Math.max(0, Number(b.dailyTokenLimit) || 0);
  if ("dailyRequestLimit" in b) set.dailyRequestLimit = Math.max(0, Number(b.dailyRequestLimit) || 0);
  if ("freeOnly" in b) set.freeOnly = !!b.freeOnly;
  const [row] = await db.update(apiKeys).set(set).where(eq(apiKeys.id, Number(id))).returning();
  return row ? json(row) : bad("Not found.", 404);
});

export const DELETE = wrap<{ id: string }>(async (_r, { id }) => {
  await db.delete(apiKeys).where(eq(apiKeys.id, Number(id)));
  return json({ ok: true });
});
