import { createHash } from "node:crypto";
import { db } from "@/db";
import { cacheEntries } from "@/db/schema";
import { and, eq, lt } from "drizzle-orm";

/**
 * Exact-request response cache for the gateway.
 *
 * The key is a SHA-256 of the *semantic* content of the request: the model, the messages,
 * the system prompt and the sampling-relevant parameters. Cache keys and cached bodies are
 * persisted so the cache survives restarts (and is shared between serverless instances).
 *
 * The cache is opt-in and off by default; when enabled only requests without tools,
 * images or streaming are cached, because those responses are context-dependent.
 */

export type CacheConfig = {
  enabled: boolean;
  ttlSec: number;
  /** Only cache responses from providers flagged free. */
  freeOnly: boolean;
  maxEntries: number;
};

export const DEFAULT_CACHE: CacheConfig = { enabled: false, ttlSec: 3600, freeOnly: false, maxEntries: 500 };

export function cacheKeyFor(model: string, body: Record<string, unknown>): string | null {
  if (body.stream) return null;
  if (body.tools || body.tool_choice) return null;
  if (body.response_format && (body.response_format as { type?: string })?.type !== "text") return null;
  const messages = (body.messages as unknown[]) ?? [];
  const hasImage = JSON.stringify(messages).includes('"image_url"');
  if (hasImage) return null;
  const norm = JSON.stringify({
    m: model,
    msgs: messages,
    t: body.temperature ?? null,
    p: body.top_p ?? null,
    mt: body.max_tokens ?? null,
    s: body.seed ?? null,
    r: body.response_format ?? null,
  });
  return createHash("sha256").update(norm).digest("hex");
}

export async function cacheGet(hash: string): Promise<{ body: Record<string, unknown>; model: string; promptTokens: number; completionTokens: number } | null> {
  try {
    const [row] = await db.select().from(cacheEntries).where(eq(cacheEntries.hash, hash));
    if (!row) return null;
    if (row.expiresAt.getTime() < Date.now()) {
      void db.delete(cacheEntries).where(eq(cacheEntries.hash, hash)).catch(() => {});
      return null;
    }
    void db.update(cacheEntries).set({ hits: row.hits + 1 }).where(eq(cacheEntries.hash, hash)).catch(() => {});
    return { body: row.body as Record<string, unknown>, model: row.model, promptTokens: row.promptTokens, completionTokens: row.completionTokens };
  } catch {
    return null;
  }
}

export async function cacheSet(
  hash: string,
  body: Record<string, unknown>,
  model: string,
  promptTokens: number,
  completionTokens: number,
  cfg: CacheConfig,
): Promise<void> {
  try {
    const exp = new Date(Date.now() + Math.max(30, cfg.ttlSec) * 1000);
    await db
      .insert(cacheEntries)
      .values({ hash, body, model, promptTokens, completionTokens, expiresAt: exp })
      .onConflictDoUpdate({
        target: cacheEntries.hash,
        set: { body, model, promptTokens, completionTokens, expiresAt: exp },
      });
    // Opportunistic pruning keeps the table small.
    void db
      .delete(cacheEntries)
      .where(lt(cacheEntries.expiresAt, new Date()))
      .catch(() => {});
  } catch {
    /* cache failures never break a request */
  }
}

export async function cacheStats(): Promise<{ entries: number; expiring: number }> {
  try {
    const rows = await db.select().from(cacheEntries);
    return { entries: rows.length, expiring: rows.filter((r) => r.expiresAt.getTime() < Date.now()).length };
  } catch {
    return { entries: 0, expiring: 0 };
  }
}

export async function cacheClear(): Promise<void> {
  try {
    await db.delete(cacheEntries);
  } catch {
    /* ignore */
  }
}

export { and };
