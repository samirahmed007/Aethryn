import { db } from "@/db";
import { models, providers } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";
import { testChatModel, CHAT_TESTS } from "@/lib/router";
import { testMediaTarget } from "@/lib/media";
import { addLog } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

export const POST = wrap(async (req) => {
  const { ids, tests } = (await req.json()) as { ids: number[]; tests?: string[] };
  if (!ids?.length) return bad("No models selected.");
  const rows = await db.select().from(models).where(inArray(models.id, ids));
  const out: Record<number, unknown> = {};
  const queue = [...rows];
  const worker = async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      const [p] = await db.select().from(providers).where(eq(providers.id, m.providerId));
      const t0 = Date.now();
      let result: { at: string; ok: boolean; latencyMs: number; results: Record<string, { ok: boolean; note?: string; ms?: number }> };
      let caps = m.caps;
      if (!p) continue;
      if (p.requiresKey && !p.apiKey) {
        result = { at: new Date().toISOString(), ok: false, latencyMs: 0, results: { config: { ok: false, note: "API key is not set for this provider." } } };
      } else if (m.type === "chat") {
        const r = await testChatModel({ provider: p, modelId: m.modelId, row: m }, tests?.length ? tests : [...CHAT_TESTS]);
        caps = r.caps;
        result = { at: new Date().toISOString(), ok: r.ok, latencyMs: Date.now() - t0, results: r.results };
      } else if (m.type === "image" || m.type === "video") {
        const r = await testMediaTarget({ provider: p, modelId: m.modelId, row: m }, m.type);
        result = { at: new Date().toISOString(), ok: r.ok, latencyMs: Date.now() - t0, results: { [m.type]: r } };
      } else {
        result = { at: new Date().toISOString(), ok: true, latencyMs: 0, results: { info: { ok: true, note: `Type '${m.type}' has no automated test.` } } };
      }
      await db.update(models).set({ test: result, caps }).where(eq(models.id, m.id));
      if (!result.ok) await addLog("warn", "capability-test", `${p.name} · ${m.modelId}: ${Object.entries(result.results).filter(([, v]) => !v.ok).map(([k, v]) => `${k}: ${v.note}`).join("; ")}`, { provider: p.id });
      out[m.id] = { test: result, caps };
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return json({ ok: true, results: out });
});
