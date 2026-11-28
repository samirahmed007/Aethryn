import { db } from "@/db";
import { models } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";
import { inferCaps, inferType } from "@/lib/catalog";

export const dynamic = "force-dynamic";

export const PATCH = wrap(async (req) => {
  const { ids, patch } = await req.json();
  if (!Array.isArray(ids) || !ids.length) return bad("No models selected.");
  const allowed = ["enabled", "singleAttempt", "name", "type", "contextLength", "maxOutput", "caps", "free"];
  const set: Record<string, unknown> = {};
  for (const k of allowed) if (k in patch) set[k] = patch[k];
  if (!Object.keys(set).length) return bad("Nothing to update.");
  // process in chunks to stay under parameter limits
  for (let i = 0; i < ids.length; i += 500) await db.update(models).set(set).where(inArray(models.id, ids.slice(i, i + 500)));
  return json({ ok: true, count: ids.length });
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  if (!b.providerId || !b.modelId) return bad("providerId and modelId are required.");
  const type = b.type ?? inferType(b.modelId);
  const [row] = await db
    .insert(models)
    .values({ providerId: b.providerId, modelId: String(b.modelId).trim(), name: b.name ?? "", type, caps: b.caps ?? inferCaps(b.modelId), contextLength: b.contextLength ?? null, enabled: true })
    .onConflictDoNothing()
    .returning();
  if (!row) return bad("That model already exists for this provider.");
  return json(row);
});

export const DELETE = wrap(async (req) => {
  const ids = (new URL(req.url).searchParams.get("ids") ?? "").split(",").map(Number).filter(Boolean);
  if (!ids.length) return bad("No ids.");
  await db.delete(models).where(inArray(models.id, ids));
  return json({ ok: true });
});
