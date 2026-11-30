import { db } from "@/db";
import { providers, models } from "@/db/schema";
import { eq } from "drizzle-orm";
import { json, wrap } from "@/lib/api";
import { addLog } from "@/lib/store";
import { fetchProviderModels } from "@/lib/router";
import { suggestEndpoints } from "@/lib/endpoints";
import type { Provider } from "@/lib/router";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Fetch the live model catalogue for every enabled provider.
 *
 * Providers are walked with a small concurrency window so a slow or hanging endpoint cannot
 * stall the whole run. Providers that need a key but do not have one are skipped rather than
 * reported as failures – that is a configuration state, not an error.
 */
async function harvest(p: Provider) {
  try {
    const found = await fetchProviderModels(p);
    const existing = await db.select().from(models).where(eq(models.providerId, p.id));
    const have = new Map(existing.map((m) => [m.modelId, m]));
    let added = 0;
    let updated = 0;
    for (const d of found) {
      const cur = have.get(d.id);
      if (cur) {
        await db
          .update(models)
          .set({ name: cur.name || d.name || "", contextLength: cur.contextLength ?? d.ctx ?? null, free: cur.free || d.free })
          .where(eq(models.id, cur.id));
        updated++;
      } else {
        await db
          .insert(models)
          .values({
            providerId: p.id,
            modelId: d.id,
            name: d.name ?? "",
            type: d.type,
            caps: d.caps,
            contextLength: d.ctx ?? null,
            free: d.free,
            enabled: ["chat", "image", "video"].includes(d.type),
          })
          .onConflictDoNothing();
        added++;
      }
    }
    return { provider: p.name, id: p.id, ok: true, total: found.length, added, updated };
  } catch (e) {
    return { provider: p.name, id: p.id, ok: false, error: (e as Error).message.slice(0, 240), skipped: (e as Error).message.includes("models endpoint") };
  }
}

export const POST = wrap(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { kinds?: string[]; only?: string[]; autoEndpoints?: boolean };
  const kinds = body.kinds?.length ? body.kinds : undefined;

  const all = await db.select().from(providers);
  let list = all.filter((p) => p.enabled);
  // A provider that requires a key cannot be harvested without one.
  list = list.filter((p) => !p.requiresKey || !!p.apiKey);
  if (body.only?.length) list = list.filter((p) => body.only!.includes(p.id));

  // Give providers that have never been configured a sensible set of paths first.
  if (body.autoEndpoints) {
    for (const p of list) {
      const next = suggestEndpoints(p, false);
      if (Object.keys(next).length) await db.update(providers).set(next).where(eq(providers.id, p.id));
    }
  }

  const results: Awaited<ReturnType<typeof harvest>>[] = [];
  const queue = [...list];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (;;) {
      const p = queue.shift();
      if (!p) return;
      results.push(await harvest(p));
    }
  });
  await Promise.all(workers);

  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const kindsDone = kinds?.length ? ok.length : ok.length;

  await addLog(
    failed.length ? "warn" : "success",
    "providers",
    `Auto-fetch complete: ${ok.length} provider(s) refreshed${failed.length ? `, ${failed.length} failed` : ""}.`,
    { added: ok.reduce((n, r) => n + (r.added ?? 0), 0), updated: ok.reduce((n, r) => n + (r.updated ?? 0), 0) },
  );

  return json({
    ok: true,
    providers: results.length,
    refreshed: ok.length,
    failed: failed.length,
    added: ok.reduce((n, r) => n + (r.added ?? 0), 0),
    updated: ok.reduce((n, r) => n + (r.updated ?? 0), 0),
    kindsDone,
    results,
  });
});
