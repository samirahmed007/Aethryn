import { db } from "@/db";
import { apiKeys, keyUsage } from "@/db/schema";
import { eq, and, sql } from "drizzle-orm";
import { getSettings } from "./store";
import { isFreeModel } from "./pricing";

export type GatewayAuth =
  | { ok: true; keyName: string; keyId?: number; limits?: KeyLimits; freeOnly?: boolean; allowed?: string; blocked?: string }
  | { ok: false; response: Response };

export type KeyLimits = {
  rpmLimit: number;
  dailyTokenLimit: number;
  dailyRequestLimit: number;
};

export function oaiError(status: number, message: string, type = "invalid_request_error", extra?: Record<string, unknown>) {
  return Response.json({ error: { message, type, code: status, ...extra } }, { status });
}

export function anthropicError(status: number, message: string, type = "api_error") {
  return Response.json({ type: "error", error: { type, message } }, { status });
}

const today = () => new Date().toISOString().slice(0, 10);

/** Rolling per-minute request counter for a key (in-memory, per instance). */
const rpm = new Map<string, { count: number; reset: number }>();

function rpmExceeded(keyId: number, limit: number): boolean {
  if (!limit) return false;
  const now = Date.now();
  const k = String(keyId);
  const cur = rpm.get(k);
  if (!cur || cur.reset <= now) {
    rpm.set(k, { count: 1, reset: now + 60_000 });
    return false;
  }
  cur.count++;
  return cur.count > limit;
}

async function dailyUsage(keyId: number) {
  const [row] = await db.select().from(keyUsage).where(and(eq(keyUsage.keyId, keyId), eq(keyUsage.day, today())));
  return { requests: row?.requests ?? 0, promptTokens: row?.promptTokens ?? 0, completionTokens: row?.completionTokens ?? 0 };
}

export async function recordKeyUsage(keyId: number, promptTokens: number, completionTokens: number): Promise<void> {
  try {
    const day = today();
    await db
      .insert(keyUsage)
      .values({ keyId, day, requests: 1, promptTokens, completionTokens })
      .onConflictDoUpdate({
        target: [keyUsage.keyId, keyUsage.day],
        set: {
          requests: sql`${keyUsage.requests} + 1`,
          promptTokens: sql`${keyUsage.promptTokens} + ${promptTokens}`,
          completionTokens: sql`${keyUsage.completionTokens} + ${completionTokens}`,
        },
      });
  } catch {
    /* never break a request on accounting */
  }
}

export async function authGateway(req: Request, flavor: "openai" | "anthropic" = "openai"): Promise<GatewayAuth> {
  const s = await getSettings();
  const h = req.headers;
  let token = "";
  const a = h.get("authorization");
  if (a) token = a.replace(/^Bearer\s+/i, "").trim();
  if (!token) token = h.get("x-api-key") ?? h.get("api-key") ?? h.get("x-goog-api-key") ?? "";
  const fail = (msg: string) => ({
    ok: false as const,
    response: flavor === "anthropic" ? anthropicError(401, msg, "authentication_error") : oaiError(401, msg, "invalid_api_key"),
  });
  if (!token) {
    if (!s.requireGatewayKey) return { ok: true, keyName: "anonymous" };
    return fail("Missing API key. Send 'Authorization: Bearer <key>' or 'x-api-key: <key>'. Create keys in Aethryn → API Keys.");
  }
  const rows = await db.select().from(apiKeys).where(eq(apiKeys.key, token));
  const k = rows[0];
  if (!k) {
    if (!s.requireGatewayKey) return { ok: true, keyName: "anonymous" };
    return fail("Invalid API key.");
  }
  if (!k.enabled) return fail("This API key is disabled.");

  const limits: KeyLimits = {
    rpmLimit: k.rpmLimit,
    dailyTokenLimit: k.dailyTokenLimit,
    dailyRequestLimit: k.dailyRequestLimit,
  };

  if (rpmExceeded(k.id, limits.rpmLimit)) {
    return {
      ok: false,
      response:
        flavor === "anthropic"
          ? anthropicError(429, `Rate limit exceeded for key '${k.name}' (${limits.rpmLimit} requests/minute).`, "rate_limit_error")
          : oaiError(429, `Rate limit exceeded for key '${k.name}' (${limits.rpmLimit} requests/minute).`, "rate_limit_error"),
    };
  }

  if (limits.dailyRequestLimit || limits.dailyTokenLimit) {
    const u = await dailyUsage(k.id);
    if (limits.dailyRequestLimit && u.requests >= limits.dailyRequestLimit) {
      return {
        ok: false,
        response: oaiError(429, `Daily request quota reached for key '${k.name}' (${limits.dailyRequestLimit}/day).`, "rate_limit_error"),
      };
    }
    if (limits.dailyTokenLimit && u.promptTokens + u.completionTokens >= limits.dailyTokenLimit) {
      return {
        ok: false,
        response: oaiError(429, `Daily token quota reached for key '${k.name}' (${limits.dailyTokenLimit} tokens/day).`, "rate_limit_error"),
      };
    }
  }

  await db.update(apiKeys).set({ requests: sql`${apiKeys.requests} + 1`, lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id));
  return {
    ok: true,
    keyName: k.name,
    keyId: k.id,
    limits,
    freeOnly: k.freeOnly,
    allowed: k.allowedModels,
    blocked: k.blockedModels,
  };
}

/** Checks whether a key is permitted to use a specific model. */
export function keyAllowsModel(auth: GatewayAuth, model: string): boolean {
  if (!auth.ok || auth.keyId === undefined) return true;
  if (auth.freeOnly && !isFreeModel(model)) return false;
  const blocked = (auth.blocked ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (blocked.some((b) => model === b || model.endsWith(`/${b}`) || model.includes(b))) return false;
  const allowed = (auth.allowed ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!allowed.length) return true;
  return allowed.some((x) => model === x || model.endsWith(`/${x}`) || model.includes(x));
}

/** Exports the per-key usage for the API & Gateway page. */
export async function keyUsageSummary() {
  try {
    const rows = await db.select().from(keyUsage).where(eq(keyUsage.day, today()));
    return rows;
  } catch {
    return [];
  }
}
