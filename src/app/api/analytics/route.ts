import { db } from "@/db";
import { requests } from "@/db/schema";
import { desc, gt, sql } from "drizzle-orm";
import { json, wrap } from "@/lib/api";
import { estimateCost, priceFor } from "@/lib/pricing";
import { totalHealthSummary } from "@/lib/health";

export const dynamic = "force-dynamic";

/**
 * Cost & usage analytics over a rolling window.
 */
export const GET = wrap(async (req) => {
  const url = new URL(req.url);
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 7));
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const rows = await db.select().from(requests).where(gt(requests.ts, since)).orderBy(desc(requests.id)).limit(20000);

  const perModel = new Map<string, { model: string; provider: string; requests: number; ok: number; tokens: number; cost: number; latency: number }>();
  const perProvider = new Map<string, { provider: string; requests: number; ok: number; tokens: number; cost: number }>();
  const perDay = new Map<string, { day: string; requests: number; tokens: number; cost: number; errors: number }>();

  let totalTokens = 0;
  let totalCost = 0;
  let errors = 0;
  let latencySum = 0;

  for (const r of rows) {
    const model = r.model || r.requestedModel || "unknown";
    const cost = estimateCost(model, r.promptTokens, r.completionTokens);
    const tokens = r.promptTokens + r.completionTokens;
    totalTokens += tokens;
    totalCost += cost;
    latencySum += r.latencyMs;
    if (!r.ok) errors++;

    const day = r.ts.toISOString().slice(0, 10);
    const d = perDay.get(day) ?? { day, requests: 0, tokens: 0, cost: 0, errors: 0 };
    d.requests++;
    d.tokens += tokens;
    d.cost += cost;
    if (!r.ok) d.errors++;
    perDay.set(day, d);

    const m = perModel.get(model) ?? { model, provider: r.provider, requests: 0, ok: 0, tokens: 0, cost: 0, latency: 0 };
    m.requests++;
    if (r.ok) m.ok++;
    m.tokens += tokens;
    m.cost += cost;
    m.latency += r.latencyMs;
    perModel.set(model, m);

    const p = r.provider || "unknown";
    const pv = perProvider.get(p) ?? { provider: p, requests: 0, ok: 0, tokens: 0, cost: 0 };
    pv.requests++;
    if (r.ok) pv.ok++;
    pv.tokens += tokens;
    pv.cost += cost;
    perProvider.set(p, pv);
  }

  const health = await totalHealthSummary();
  const freeTokens = [...perModel.entries()].filter(([m]) => priceFor(m).free).reduce((a, [, v]) => a + v.tokens, 0);

  return json({
    days,
    totals: {
      requests: rows.length,
      errors,
      successRate: rows.length ? Math.round(((rows.length - errors) / rows.length) * 100) : 100,
      tokens: totalTokens,
      cost: Number(totalCost.toFixed(4)),
      avgLatency: rows.length ? Math.round(latencySum / rows.length) : 0,
      freeTokenShare: totalTokens ? Math.round((freeTokens / totalTokens) * 100) : 0,
    },
    byModel: [...perModel.values()].sort((a, b) => b.cost - a.cost || b.requests - a.requests).slice(0, 25),
    byProvider: [...perProvider.values()].sort((a, b) => b.requests - a.requests),
    byDay: [...perDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    health,
  });
});
