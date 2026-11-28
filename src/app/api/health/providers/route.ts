import { db } from "@/db";
import { providers, models } from "@/db/schema";
import { json, wrap } from "@/lib/api";
import { allHealth, describe, healthScore, resetHealth, totalHealthSummary } from "@/lib/health";
import { priceFor } from "@/lib/pricing";

export const dynamic = "force-dynamic";

/**
 * Provider health, latency and cost intelligence.
 * Powers the Health &amp; Analytics page and the router's circuit breaker.
 */
export const GET = wrap(async () => {
  const [ps, ms, health] = await Promise.all([db.select().from(providers), db.select().from(models), allHealth()]);
  const hMap = new Map(health.map((h) => [h.providerId, h]));
  const enabledModels = ms.filter((m) => m.enabled);

  const rows = ps
    .map((p) => {
      const h = hMap.get(p.id);
      const d = h ? describe(h) : { status: "unknown" as const, label: "No data", successRate: 100 };
      const pms = enabledModels.filter((m) => m.providerId === p.id);
      const free = pms.filter((m) => m.free).length;
      const minCost = pms.length ? Math.min(...pms.map((m) => { const pr = priceFor(m.modelId); return pr.input + pr.output; })) : 0;
      return {
        providerId: p.id,
        name: p.name,
        category: p.category,
        enabled: p.enabled,
        ready: !p.requiresKey || !!p.apiKey,
        status: d.status,
        label: d.label,
        successRate: d.successRate,
        avgLatencyMs: h?.avgLatencyMs ?? 0,
        lastLatencyMs: h?.lastLatencyMs ?? 0,
        openUntil: h?.openUntil ?? 0,
        lastError: h?.lastError ?? "",
        score: h ? Number(healthScore(h).toFixed(3)) : 0.5,
        models: pms.length,
        freeModels: free,
        cheapest: minCost,
      };
    })
    .sort((a, b) => (a.enabled === b.enabled ? b.score - a.score : a.enabled ? -1 : 1));

  const summary = await totalHealthSummary();
  return json({ rows, summary });
});

export const DELETE = wrap(async () => {
  await resetHealth();
  return json({ ok: true });
});
