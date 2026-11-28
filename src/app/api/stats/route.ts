import { db } from "@/db";
import { requests, apiKeys, mediaItems, chats } from "@/db/schema";
import { desc, gt, sql } from "drizzle-orm";
import { json, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = wrap(async () => {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const rows = await db.select().from(requests).where(gt(requests.ts, since)).orderBy(desc(requests.id)).limit(5000);
  const hours: { h: number; ok: number; err: number }[] = [];
  const now = Date.now();
  for (let i = 23; i >= 0; i--) hours.push({ h: new Date(now - i * 3600_000).getHours(), ok: 0, err: 0 });
  const top = new Map<string, number>();
  let lat = 0;
  let tokens = 0;
  for (const r of rows) {
    const idx = 23 - Math.min(23, Math.floor((now - r.ts.getTime()) / 3600_000));
    if (r.ok) hours[idx].ok++;
    else hours[idx].err++;
    lat += r.latencyMs;
    tokens += r.promptTokens + r.completionTokens;
    if (r.model) top.set(r.model, (top.get(r.model) ?? 0) + 1);
  }
  const okCount = rows.filter((r) => r.ok).length;
  const [k] = await db.select({ n: sql<number>`count(*)::int` }).from(apiKeys);
  const [m] = await db.select({ n: sql<number>`count(*)::int` }).from(mediaItems);
  const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(chats);
  return json({
    total: rows.length,
    ok: okCount,
    successRate: rows.length ? Math.round((okCount / rows.length) * 100) : 100,
    avgLatency: rows.length ? Math.round(lat / rows.length) : 0,
    tokens,
    hours,
    top: [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([model, n]) => ({ model, n })),
    recent: rows.slice(0, 12),
    keys: k.n,
    media: m.n,
    chats: c.n,
  });
});
