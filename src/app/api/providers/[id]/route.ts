import { db } from "@/db";
import { providers, models } from "@/db/schema";
import { eq } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";
import { addLog } from "@/lib/store";
import { fetchProviderModels, callTarget, classify, streamEvents } from "@/lib/router";
import { suggestEndpoints } from "@/lib/endpoints";

export const dynamic = "force-dynamic";

const FIELDS = ["name", "description", "website", "keyUrl", "baseUrl", "apiKey", "requiresKey", "authType", "authHeader", "authPrefix", "headers", "chatPath", "modelsPath", "imagePath", "videoPath", "imageAdapter", "videoAdapter", "params", "adapterConfig", "timeoutSec", "retries", "singleAttempt", "enabled", "priority", "notes"] as const;

export const PATCH = wrap<{ id: string }>(async (req, { id }) => {
  const b = await req.json();
  const [cur] = await db.select().from(providers).where(eq(providers.id, id));
  if (!cur) return bad("Provider not found.", 404);
  const patch: Record<string, unknown> = {};
  for (const f of FIELDS) if (f in b) patch[f] = b[f];
  if (typeof patch.apiKey === "string") patch.apiKey = patch.apiKey.trim();
  if (patch.apiKey && !cur.apiKey && cur.requiresKey && !("enabled" in b)) patch.enabled = true;
  if (!Object.keys(patch).length) return json(cur);
  const [row] = await db.update(providers).set(patch).where(eq(providers.id, id)).returning();
  return json(row);
});

export const DELETE = wrap<{ id: string }>(async (_req, { id }) => {
  const [cur] = await db.select().from(providers).where(eq(providers.id, id));
  if (!cur) return bad("Provider not found.", 404);
  if (cur.builtin) return bad("Built-in providers cannot be deleted – disable them instead.");
  await db.delete(models).where(eq(models.providerId, id));
  await db.delete(providers).where(eq(providers.id, id));
  await addLog("info", "providers", `Provider '${cur.name}' deleted.`);
  return json({ ok: true });
});

export const POST = wrap<{ id: string }>(async (req, { id }) => {
  const b = (await req.json()) as { action?: string; force?: boolean };
  const action = b.action ?? "";
  const [p] = await db.select().from(providers).where(eq(providers.id, id));
  if (!p) return bad("Provider not found.", 404);

  if (action === "fetch") {
    try {
      const found = await fetchProviderModels(p);
      const existing = await db.select().from(models).where(eq(models.providerId, id));
      const have = new Map(existing.map((m) => [m.modelId, m]));
      let added = 0;
      let updated = 0;
      for (const d of found) {
        const cur = have.get(d.id);
        if (cur) {
          await db.update(models).set({ name: cur.name || d.name || "", contextLength: cur.contextLength ?? d.ctx ?? null, free: cur.free || d.free }).where(eq(models.id, cur.id));
          updated++;
        } else {
          await db.insert(models).values({ providerId: id, modelId: d.id, name: d.name ?? "", type: d.type, caps: d.caps, contextLength: d.ctx ?? null, free: d.free, enabled: ["chat", "image", "video"].includes(d.type) }).onConflictDoNothing();
          added++;
        }
      }
      await addLog("success", "providers", `${p.name}: fetched ${found.length} models (${added} new, ${updated} existing).`);
      return json({ ok: true, total: found.length, added, updated });
    } catch (e) {
      const msg = (e as Error).message;
      await addLog("error", "providers", `${p.name}: could not fetch models – ${msg}`, { provider: id, url: p.baseUrl + p.modelsPath });
      return json({ ok: false, error: msg });
    }
  }

  if (action === "auto-endpoints") {
    const next = suggestEndpoints(p, !!b.force);
    if (!Object.keys(next).length) {
      return json({ ok: true, changed: false, message: `All endpoints for ${p.name} are already configured.` });
    }
    await db.update(providers).set(next).where(eq(providers.id, id));
    const [row] = await db.select().from(providers).where(eq(providers.id, id));
    await addLog("success", "providers", `${p.name}: auto-configured ${Object.keys(next).join(", ")}.`);
    return json({ ok: true, changed: true, provider: row, message: `Auto-configured ${Object.keys(next).join(", ")}.` });
  }

  if (action === "test") {
    const t0 = Date.now();
    try {
      if (p.requiresKey && !p.apiKey) throw new Error("API key is not set.");
      const chat = (await db.select().from(models).where(eq(models.providerId, id))).find((m) => m.type === "chat");
      if (chat) {
        const res = await callTarget({ provider: p, modelId: chat.modelId, row: chat }, { messages: [{ role: "user", content: "Say OK" }] }, true, Math.min(60, p.timeoutSec));
        if (!res.ok) {
          const f = classify({ provider: p, modelId: chat.modelId }, res.status, await res.text());
          throw new Error(f.reason);
        }
        let n = 0;
        for await (const ev of streamEvents(res)) if (ev.type === "text" || ev.type === "think") n++;
        if (!n) throw new Error("Connected, but the model returned no content.");
        await addLog("success", "providers", `${p.name}: connection OK via ${chat.modelId} (${Date.now() - t0}ms).`);
        return json({ ok: true, ms: Date.now() - t0, message: `Connected – ${chat.modelId} replied.` });
      }
      const found = await fetchProviderModels(p);
      return json({ ok: true, ms: Date.now() - t0, message: `Connected – ${found.length} models visible.` });
    } catch (e) {
      const msg = (e as Error).message;
      await addLog("error", "providers", `${p.name}: connection test failed – ${msg}`, { provider: id });
      return json({ ok: false, error: msg, ms: Date.now() - t0 });
    }
  }
  return bad("Unknown action.");
});
