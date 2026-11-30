import { db, migrate, schemaReady, DRIVER } from "@/db";
import { settings, logs, requests, providers, models, apiKeys } from "@/db/schema";
import { eq, sql } from "drizzle-orm";
import { CATALOG, inferType } from "./catalog";

export type Settings = {
  defaultModel: string; // "pid::model" | combo name | "auto"
  defaultImageModel: string;
  defaultVideoModel: string;
  autoChain: { providerId: string; modelId: string; enabled?: boolean }[];
  /** Ordering strategy for the global auto chain: fallback | round-robin | random | fastest | cheapest | healthiest */
  autoChainStrategy: string;
  directFallback: boolean;
  unknownModelFallback: boolean;
  requireGatewayKey: boolean;
  agentMaxSteps: number;
  maxContinuations: number;
  shellEnabled: boolean;
  commandTimeoutSec: number;
  systemPrompt: string;
  searchEngine: string; // auto | bing | tavily | brave | searxng
  tavilyKey: string;
  braveKey: string;
  searxngUrl: string;
  disabledSkills: string[];
  theme: string;
  logRetention: number;
  /** Let the agent spawn specialised sub-agents (explore / research / review / verify). */
  subAgentsEnabled: boolean;
  /** Maximum number of concurrent sub-agents. */
  maxSubAgents: number;
  /** Force a verification pass before the agent gives its final answer. */
  verifyBeforeFinal: boolean;
  /** Network egress for tools (web_search / fetch_url / spawn_agent). */
  networkEnabled: boolean;
  /** Enable the gateway response cache. */
  cacheEnabled: boolean;
  cacheTtlSec: number;
  cacheFreeOnly: boolean;
  /** Prefer free (zero-cost) models inside the auto chain. */
  preferFreeModels: boolean;
  /** Global reasoning trace toggle for reasoning models. */
  thinkingMode: boolean;
  /** External MCP servers whose tools are exposed to the agent. */
  mcpServers: { id: string; name: string; transport: "http" | "stdio"; url?: string; command?: string; args?: string[]; env?: Record<string, string>; headers?: Record<string, string>; enabled: boolean; timeoutMs?: number }[];
  /**
   * The last known tool list of every MCP server.
   *
   * It keeps the tool belt stable between turns on a deployment where every request is a
   * fresh instance, and it lets the interface show what a server offers even while it is
   * unreachable.
   */
  mcpToolCache?: Record<string, { tools: { name: string; description: string; inputSchema: Record<string, unknown> }[]; at: number }>;
  /**
   * Let the agent work on the real machine instead of inside the chat sandbox.
   *
   * Off by default. When on, `agentLocalRoot` is the only folder the agent can reach.
   */
  agentLocalAccess: boolean;
  /** The folder the agent may use when local access is on. Empty means the home folder. */
  agentLocalRoot: string;
  /** Save the files an assistant produces into the workspace automatically. */
  autoSaveFiles: boolean;
  /** Show the side workspace panel with the file tree, code, preview, terminal and publish. */
  workspaceDock: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  defaultModel: "auto",
  defaultImageModel: "",
  defaultVideoModel: "",
  autoChain: [],
  autoChainStrategy: "fallback",
  directFallback: true,
  unknownModelFallback: true,
  requireGatewayKey: true,
  agentMaxSteps: 200,
  maxContinuations: 200,
  shellEnabled: true,
  commandTimeoutSec: 900,
  systemPrompt: "",
  searchEngine: "auto",
  tavilyKey: "",
  braveKey: "",
  searxngUrl: "",
  disabledSkills: [],
  theme: "dark",
  logRetention: 2000,
  subAgentsEnabled: true,
  maxSubAgents: 3,
  verifyBeforeFinal: false,
  networkEnabled: true,
  cacheEnabled: false,
  cacheTtlSec: 3600,
  cacheFreeOnly: false,
  preferFreeModels: true,
  thinkingMode: false,
  mcpServers: [],
  mcpToolCache: {},
  agentLocalAccess: false,
  agentLocalRoot: "",
  autoSaveFiles: true,
  workspaceDock: true,
};

let seeded: Promise<void> | null = null;

async function ensureSchema() {
  // Drizzle tracks applied migrations itself, so this is a no-op after the first run and is
  // safe to call on every request.
  await migrate();
  if (await schemaReady()) return;
  // Migrations ran but the tables are missing (e.g. a partially provisioned database).
  throw new Error(
    `Database schema is missing. Run "npx drizzle-kit migrate" against DATABASE_URL, or point AETHRYN at a reachable Postgres.`,
  );
}

export function ensureSeed(): Promise<void> {
  if (!seeded) {
    seeded = (async () => {
      await ensureSchema();
      const existing = await db.select({ id: providers.id }).from(providers);
      const have = new Set(existing.map((p) => p.id));
      for (const p of CATALOG) {
        if (have.has(p.id)) continue;
        await db
          .insert(providers)
          .values({
            id: p.id,
            name: p.name,
            category: p.category,
            description: p.description,
            website: p.website ?? "",
            keyUrl: p.keyUrl ?? "",
            baseUrl: p.baseUrl,
            apiKey: p.apiKey ?? "",
            requiresKey: p.requiresKey,
            authType: p.authType ?? (p.requiresKey || p.apiKey ? "bearer" : "none"),
            authHeader: p.authHeader ?? "Authorization",
            authPrefix: p.authPrefix ?? "Bearer ",
            headers: p.headers ?? {},
            chatPath: p.chatPath ?? "/chat/completions",
            modelsPath: p.modelsPath ?? "/models",
            imagePath: p.imagePath ?? "/images/generations",
            videoPath: p.videoPath ?? "",
            imageAdapter: p.imageAdapter ?? "none",
            videoAdapter: p.videoAdapter ?? "none",
            priority: p.priority,
            notes: p.notes ?? "",
            builtin: true,
            enabled: p.category === "free-nokey" || p.category === "local" ? p.category === "free-nokey" : false,
          })
          .onConflictDoNothing();
      }
      // Model catalogues evolve with the app – add any catalog model that is missing, without
      // ever touching models the operator has customised (disabled, renamed, re-typed).
      for (const p of CATALOG) {
        const rows = await db.select().from(models).where(eq(models.providerId, p.id));
        const known = new Set(rows.map((r) => r.modelId));
        for (const m of p.models) {
          if (known.has(m.id)) continue;
          await db
            .insert(models)
            .values({
              providerId: p.id,
              modelId: m.id,
              name: m.name ?? "",
              type: m.type ?? inferType(m.id),
              caps: m.caps ?? {},
              contextLength: m.ctx ?? null,
              free: m.free ?? false,
              enabled: true,
            })
            .onConflictDoNothing();
        }
      }
      const s = await db.select().from(settings).where(eq(settings.key, "__init"));
      if (!s.length) {
        await db.insert(settings).values({ key: "__init", value: true }).onConflictDoNothing();
        const keys = await db.select().from(apiKeys);
        if (!keys.length) {
          await db.insert(apiKeys).values({ name: "Default key", key: newKey() });
        }
        await db.insert(logs).values({ level: "info", source: "system", message: "Aethryn initialised – built-in providers seeded." });
      }
    })().catch((e) => {
      seeded = null;
      throw e;
    });
  }
  return seeded;
}

export function newKey() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return "aeth-sk-" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export async function getSettings(): Promise<Settings> {
  await ensureSeed();
  const rows = await db.select().from(settings);
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) out[r.key] = r.value;
  return out as Settings;
}

export async function setSettings(patch: Partial<Settings>) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    await db.insert(settings).values({ key: k, value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
  }
}

export type LogLevel = "info" | "warn" | "error" | "success";

export async function addLog(level: LogLevel, source: string, message: string, detail?: Record<string, unknown> | null) {
  try {
    await db.insert(logs).values({ level, source, message: message.slice(0, 4000), detail: detail ?? null });
    if (Math.random() < 0.02) {
      await db.execute(sql`delete from logs where id < (select coalesce(max(id),0) - 3000 from logs)`);
    }
  } catch {
    /* never throw from logging */
  }
}

export async function recordRequest(r: {
  endpoint: string;
  requestedModel?: string;
  provider?: string;
  model?: string;
  status?: number;
  ok: boolean;
  latencyMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  error?: string;
  keyName?: string;
}) {
  try {
    await db.insert(requests).values({
      endpoint: r.endpoint,
      requestedModel: r.requestedModel ?? "",
      provider: r.provider ?? "",
      model: r.model ?? "",
      status: r.status ?? (r.ok ? 200 : 500),
      ok: r.ok,
      latencyMs: Math.round(r.latencyMs ?? 0),
      promptTokens: r.promptTokens ?? 0,
      completionTokens: r.completionTokens ?? 0,
      error: (r.error ?? "").slice(0, 1000),
      keyName: r.keyName ?? "",
    });
  } catch {
    /* ignore */
  }
}
