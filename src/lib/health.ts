import { db } from "@/db";
import { providerHealth } from "@/db/schema";
import { eq, sql } from "drizzle-orm";

/**
 * Provider health & circuit breaking.
 *
 * Every router attempt reports the outcome. The health table keeps a rolling count plus an
 * exponential moving average of the latency, and opens a circuit when a provider starts
 * failing so the router stops burning time on it.
 *
 * A provider is "tripped" (circuit open) when it accumulates `failThreshold` consecutive
 * failures. It is then skipped for `cooldownSec` and probed again with a half-open request.
 * A single success closes it again.
 */

export type HealthRow = {
  providerId: string;
  ok: number;
  fail: number;
  avgLatencyMs: number;
  lastLatencyMs: number;
  openUntil: number;
  lastError: string;
  lastOkAt: Date | null;
};

export const FAIL_THRESHOLD = 3;
export const COOLDOWN_SEC = 90;
/** Above this failure ratio a provider is skipped even if the absolute count is low. */
export const FAIL_RATIO = 0.75;
export const MIN_SAMPLES = 4;

const g = globalThis as typeof globalThis & { __aethHealth?: Map<string, HealthRow> };
const cache = (g.__aethHealth ??= new Map<string, HealthRow>());

function key(providerId: string) {
  return providerId;
}

export async function getHealth(providerId: string): Promise<HealthRow> {
  const k = key(providerId);
  const cached = cache.get(k);
  if (cached) return cached;
  try {
    const [row] = await db.select().from(providerHealth).where(eq(providerHealth.providerId, providerId));
    const v: HealthRow = row
      ? {
          providerId: row.providerId,
          ok: row.ok,
          fail: row.fail,
          avgLatencyMs: row.avgLatencyMs,
          lastLatencyMs: row.lastLatencyMs,
          openUntil: row.openUntil,
          lastError: row.lastError,
          lastOkAt: row.lastOkAt,
        }
      : { providerId, ok: 0, fail: 0, avgLatencyMs: 0, lastLatencyMs: 0, openUntil: 0, lastError: "", lastOkAt: null };
    cache.set(k, v);
    return v;
  } catch {
    const v: HealthRow = { providerId, ok: 0, fail: 0, avgLatencyMs: 0, lastLatencyMs: 0, openUntil: 0, lastError: "", lastOkAt: null };
    cache.set(k, v);
    return v;
  }
}

export async function allHealth(): Promise<HealthRow[]> {
  try {
    const rows = await db.select().from(providerHealth);
    for (const r of rows) {
      cache.set(r.providerId, {
        providerId: r.providerId,
        ok: r.ok,
        fail: r.fail,
        avgLatencyMs: r.avgLatencyMs,
        lastLatencyMs: r.lastLatencyMs,
        openUntil: r.openUntil,
        lastError: r.lastError,
        lastOkAt: r.lastOkAt,
      });
    }
    return rows.map((r) => cache.get(r.providerId)!);
  } catch {
    return [];
  }
}

function nextEma(prev: number, sample: number) {
  if (!prev) return sample;
  return Math.round(prev * 0.7 + sample * 0.3);
}

export async function recordSuccess(providerId: string, latencyMs: number): Promise<void> {
  const h = await getHealth(providerId);
  const updated: HealthRow = {
    ...h,
    ok: h.ok + 1,
    fail: 0,
    avgLatencyMs: nextEma(h.avgLatencyMs, Math.max(1, Math.round(latencyMs))),
    lastLatencyMs: Math.round(latencyMs),
    openUntil: 0,
    lastError: "",
    lastOkAt: new Date(),
  };
  cache.set(key(providerId), updated);
  try {
    await db
      .insert(providerHealth)
      .values({
        providerId,
        ok: updated.ok,
        fail: 0,
        avgLatencyMs: updated.avgLatencyMs,
        lastLatencyMs: updated.lastLatencyMs,
        openUntil: 0,
        lastError: "",
        lastOkAt: new Date(),
      })
      .onConflictDoUpdate({
        target: providerHealth.providerId,
        set: {
          ok: updated.ok,
          fail: 0,
          avgLatencyMs: updated.avgLatencyMs,
          lastLatencyMs: updated.lastLatencyMs,
          openUntil: 0,
          lastError: "",
          lastOkAt: new Date(),
          updatedAt: new Date(),
        },
      });
  } catch {
    /* health telemetry must never break a request */
  }
}

export async function recordFailure(providerId: string, error: string): Promise<void> {
  const h = await getHealth(providerId);
  const fail = h.fail + 1;
  const total = h.ok + fail;
  const shouldOpen = fail >= FAIL_THRESHOLD || (total >= MIN_SAMPLES && fail / total >= FAIL_RATIO);
  const updated: HealthRow = {
    ...h,
    fail,
    ok: 0,
    openUntil: shouldOpen ? Date.now() + COOLDOWN_SEC * 1000 : h.openUntil,
    lastError: error.slice(0, 500),
  };
  cache.set(key(providerId), updated);
  try {
    await db
      .insert(providerHealth)
      .values({
        providerId,
        ok: 0,
        fail,
        avgLatencyMs: h.avgLatencyMs,
        lastLatencyMs: h.lastLatencyMs,
        openUntil: updated.openUntil,
        lastError: updated.lastError,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: providerHealth.providerId,
        set: {
          ok: 0,
          fail,
          openUntil: updated.openUntil,
          lastError: updated.lastError,
          updatedAt: new Date(),
        },
      });
  } catch {
    /* ignore */
  }
}

/** True when the provider's circuit is open and the cool-down has not elapsed. */
export function isTripped(h: HealthRow, now = Date.now()): boolean {
  return h.openUntil > now;
}

/** A 0..1 score used to order equally-eligible providers (higher is better). */
export function healthScore(h: HealthRow): number {
  const total = h.ok + h.fail;
  if (!total) return 0.5;
  const success = h.ok / total;
  // Latency contributes up to 25% of the score; 400 ms ≈ neutral, 4 s ≈ a penalty.
  const lat = h.avgLatencyMs ? Math.max(0, Math.min(1, 1 - (h.avgLatencyMs - 400) / 3600)) : 0.5;
  return success * 0.75 + lat * 0.25;
}

export function describe(h: HealthRow): { status: "healthy" | "degraded" | "tripped" | "unknown"; label: string; successRate: number } {
  const total = h.ok + h.fail;
  const successRate = total ? Math.round((h.ok / total) * 100) : 100;
  if (isTripped(h)) return { status: "tripped", label: "Tripped", successRate };
  if (!total) return { status: "unknown", label: "No data", successRate };
  if (successRate >= 90) return { status: "healthy", label: "Healthy", successRate };
  if (successRate >= 60) return { status: "degraded", label: "Degraded", successRate };
  return { status: "tripped", label: "Unstable", successRate };
}

/** Clears every circuit – exposed in the UI as "Reset health". */
export async function resetHealth(): Promise<void> {
  cache.clear();
  try {
    await db.delete(providerHealth);
  } catch {
    /* ignore */
  }
}

export async function totalHealthSummary(): Promise<{ healthy: number; degraded: number; tripped: number; avgLatencyMs: number }> {
  const rows = await allHealth();
  let healthy = 0;
  let degraded = 0;
  let tripped = 0;
  let lat = 0;
  let n = 0;
  for (const r of rows) {
    const d = describe(r);
    if (d.status === "healthy") healthy++;
    else if (d.status === "degraded") degraded++;
    else if (d.status === "tripped") tripped++;
    if (r.avgLatencyMs) {
      lat += r.avgLatencyMs;
      n++;
    }
  }
  return { healthy, degraded, tripped, avgLatencyMs: n ? Math.round(lat / n) : 0 };
}
