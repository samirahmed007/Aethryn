import { db } from "@/db";
import { providers, models, combos, type ModelCaps } from "@/db/schema";
import { eq } from "drizzle-orm";
import { addLog, getSettings, ensureSeed, type Settings } from "./store";
import { inferCaps, inferType } from "./catalog";
import { deflateSync } from "node:zlib";
import { getHealth, isTripped, healthScore, recordFailure, recordSuccess, type HealthRow } from "./health";
import { priceFor } from "./pricing";
import { zaiModel, zaiThinkingParams } from "./zai";
import { resolveOutputBudget, reduceOutputBudget, isOutputBudgetRejection, type OutputBudget } from "./output";

export type Provider = typeof providers.$inferSelect;
export type ModelRow = typeof models.$inferSelect;
export type Target = { provider: Provider; modelId: string; row?: ModelRow };
export type Kind = "chat" | "image" | "video";
export type Needs = { vision?: boolean; tools?: boolean };

export type Failure = {
  providerId: string;
  providerName: string;
  model: string;
  status?: number;
  kind: "auth" | "rate" | "notfound" | "context" | "server" | "network" | "timeout" | "badrequest" | "empty" | "skipped" | "tools" | "vision";
  reason: string;
  body?: string;
  url?: string;
};

export class RouterError extends Error {
  status: number;
  failures: Failure[];
  constructor(message: string, status = 502, failures: Failure[] = []) {
    super(message);
    this.status = status;
    this.failures = failures;
  }
}

export type Plan = {
  targets: Target[];
  stopAfterFirst: boolean;
  label: string;
  via: "combo" | "direct" | "auto" | "default";
  error?: string;
  note?: string;
  /** Providers skipped because their circuit was open. */
  skippedTripped?: string[];
};

/** The strategies a combo (or the global chain) can use to order its members. */
export const STRATEGIES = ["fallback", "round-robin", "random", "fastest", "cheapest", "healthiest"] as const;
export type Strategy = (typeof STRATEGIES)[number];
export const isStrategy = (s: string): s is Strategy => (STRATEGIES as readonly string[]).includes(s);

export const estimateTokens = (s: string) => Math.ceil(s.length / 3.6);

export function joinUrl(base: string, path: string) {
  if (/^https?:\/\//i.test(path)) return path;
  const b = base.replace(/\/+$/, "");
  if (!path) return b;
  return b + (path.startsWith("/") ? path : "/" + path);
}

export function authHeaders(p: Provider, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", ...(p.headers ?? {}), ...(extra ?? {}) };
  const key = p.apiKey?.trim();
  if (key) {
    if (p.authType === "bearer") h["Authorization"] = "Bearer " + key;
    else if (p.authType === "header") h[p.authHeader || "Authorization"] = (p.authPrefix ?? "") + key;
  }
  return h;
}

export function withQueryAuth(url: string, p: Provider) {
  if (p.authType === "query" && p.apiKey) {
    const u = new URL(url);
    u.searchParams.set(p.authHeader || "key", p.apiKey);
    return u.toString();
  }
  return url;
}

export function providerUrl(p: Provider, path: string) {
  if (p.baseUrl.includes("{")) throw new Error(`Base URL of ${p.name} still contains a placeholder (${p.baseUrl.match(/\{[^}]+\}/)?.[0]}). Edit the provider and fill it in.`);
  return withQueryAuth(joinUrl(p.baseUrl, path), p);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ----------------------------- plan resolution ----------------------------- */

const rr = new Map<string, number>();

type Cat = { ps: Map<string, Provider>; ms: ModelRow[]; byKey: Map<string, ModelRow>; st: Settings };

async function loadCat(): Promise<Cat> {
  await ensureSeed();
  const [ps, ms, st] = await Promise.all([db.select().from(providers), db.select().from(models), getSettings()]);
  return { ps: new Map(ps.map((p) => [p.id, p])), ms, byKey: new Map(ms.map((m) => [`${m.providerId}::${m.modelId}`, m])), st };
}

function toTargets(c: Cat, members: { providerId: string; modelId: string; enabled?: boolean }[], kind: Kind): Target[] {
  const out: Target[] = [];
  for (const m of members) {
    if (m.enabled === false) continue;
    const p = c.ps.get(m.providerId);
    const row = c.byKey.get(`${m.providerId}::${m.modelId}`);
    if (!p || !p.enabled || !row || !row.enabled) continue;
    if (row.type !== kind) continue;
    out.push({ provider: p, modelId: row.modelId, row });
  }
  return out;
}

function defaultTargets(c: Cat, kind: Kind): Target[] {
  if (kind === "chat" && c.st.autoChain.length) {
    const t = toTargets(c, c.st.autoChain, "chat");
    if (t.length) return t;
  }
  const rows = c.ms
    .filter((m) => m.enabled && m.type === kind && c.ps.get(m.providerId)?.enabled)
    .filter((m) => {
      const p = c.ps.get(m.providerId)!;
      return !p.requiresKey || !!p.apiKey;
    })
    .sort((a, b) => (c.ps.get(a.providerId)!.priority - c.ps.get(b.providerId)!.priority) || a.id - b.id);
  let out = rows.map((row) => ({ provider: c.ps.get(row.providerId)!, modelId: row.modelId, row }));
  // "Prefer free models" pulls zero-cost models to the front without removing the paid ones.
  if (c.st.preferFreeModels) {
    out = [...out.filter((t) => t.row?.free), ...out.filter((t) => !t.row?.free)];
  }
  return out;
}

function dedupe(t: Target[]) {
  const seen = new Set<string>();
  return t.filter((x) => {
    const k = x.provider.id + "::" + x.modelId;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function applyNeeds(t: Target[], needs?: Needs) {
  let out = t;
  if (needs?.vision) {
    const f = out.filter((x) => x.row?.caps?.vision !== false);
    if (f.length) out = f;
  }
  return out;
}

/**
 * Removes providers whose circuit is open. A provider is only dropped when at least one
 * alternative remains, so a single misbehaving provider can never make the router useless.
 */
async function applyHealth(t: Target[]): Promise<{ targets: Target[]; skipped: string[] }> {
  if (t.length <= 1) return { targets: t, skipped: [] };
  const now = Date.now();
  const kept: Target[] = [];
  const skipped: string[] = [];
  for (const target of t) {
    const h = await getHealth(target.provider.id);
    if (isTripped(h, now)) {
      skipped.push(target.provider.name);
      continue;
    }
    kept.push(target);
  }
  return { targets: kept.length ? kept : t, skipped };
}

/** Sorts eligible targets by a scoring function, keeping the original order as a tie-break. */
function rankTargets(t: Target[], score: (x: Target, i: number) => number): Target[] {
  return t
    .map((x, i) => ({ x, i, s: score(x, i) }))
    .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    .map((r) => r.x);
}

/** Average tokens/second proxy: output tokens per second at a nominal 60 tok/s baseline. */
const cheapScore = (x: Target) => {
  const p = priceFor(x.modelId);
  // Free models win outright; otherwise a blend of input and output price.
  if (p.free) return 1_000_000;
  return 1 / (1 + p.input * 10 + p.output * 10);
};

const fastScore = (x: Target, health: Map<string, HealthRow>) => {
  const h = health.get(x.provider.id);
  if (!h || !h.avgLatencyMs) return 500;
  return 100_000 / Math.max(50, h.avgLatencyMs);
};

const healthyScore = (x: Target, health: Map<string, HealthRow>) => {
  const h = health.get(x.provider.id);
  return h ? healthScore(h) : 0.5;
};

/**
 * Applies a combo/chain strategy to reorder the candidate targets.
 */
export async function applyStrategy(t: Target[], strategy: string): Promise<Target[]> {
  if (t.length <= 1) return t;
  switch (strategy) {
    case "round-robin": {
      const n = (rr.get("__chain__") ?? 0) % t.length;
      rr.set("__chain__", n + 1);
      return [...t.slice(n), ...t.slice(0, n)];
    }
    case "random":
      return [...t].sort(() => Math.random() - 0.5);
    case "fastest": {
      const health = new Map<string, HealthRow>();
      await Promise.all(
        [...new Set(t.map((x) => x.provider.id))].map(async (id) => health.set(id, await getHealth(id))),
      );
      return rankTargets(t, (x) => fastScore(x, health));
    }
    case "cheapest":
      return rankTargets(t, (x) => cheapScore(x));
    case "healthiest": {
      const health = new Map<string, HealthRow>();
      await Promise.all(
        [...new Set(t.map((x) => x.provider.id))].map(async (id) => health.set(id, await getHealth(id))),
      );
      return rankTargets(t, (x) => healthyScore(x, health));
    }
    default:
      return t;
  }
}

export async function resolvePlan(requestedRaw: string, kind: Kind = "chat", needs?: Needs): Promise<Plan> {
  const c = await loadCat();
  const requested = (requestedRaw ?? "").trim();
  const lower = requested.toLowerCase();
  const direct = (pid: string, mid: string, label: string, note?: string): Plan => {
    const p = c.ps.get(pid);
    if (!p) return { targets: [], stopAfterFirst: false, label, via: "direct", error: `Provider '${pid}' not found.` };
    if (!p.enabled) return { targets: [], stopAfterFirst: false, label, via: "direct", error: `Provider '${p.name}' is disabled. Enable it in Providers.` };
    const row = c.byKey.get(`${pid}::${mid}`);
    if (row && !row.enabled) return { targets: [], stopAfterFirst: false, label, via: "direct", error: `Model '${mid}' is disabled in ${p.name}. Enable it in Models.` };
    const first: Target = { provider: p, modelId: mid, row };
    const single = p.singleAttempt || !!row?.singleAttempt;
    let targets = [first];
    if (!single && c.st.directFallback) targets = dedupe([first, ...applyNeeds(defaultTargets(c, kind), needs)]);
    return { targets, stopAfterFirst: single, label, via: "direct", note };
  };

  const isAuto = !requested || lower === "auto" || lower === "aethryn-auto" || lower === "auto-chain";
  if (isAuto) {
    if (!requested || lower === "auto") {
      const dm = c.st.defaultModel;
      if (kind === "chat" && dm && dm !== "auto" && requested === "") return resolvePlan(dm, kind, needs);
    }
    const t = applyNeeds(defaultTargets(c, kind), needs);
    const { targets: healthy, skipped } = await applyHealth(t);
    const ordered = await applyStrategy(healthy, c.st.autoChainStrategy || "fallback");
    return {
      targets: ordered,
      stopAfterFirst: false,
      label: "auto",
      via: "auto",
      skippedTripped: skipped,
      error: t.length ? undefined : `No enabled ${kind} models are ready. Enable a provider (and add its API key if required).`,
    };
  }

  const combo = (await db.select().from(combos)).find((x) => x.name.toLowerCase() === lower && x.enabled);
  if (combo) {
    let t = toTargets(c, combo.members, combo.kind as Kind);
    if (combo.kind !== kind) return { targets: [], stopAfterFirst: false, label: combo.name, via: "combo", error: `Combo '${combo.name}' is a ${combo.kind} combo, not ${kind}.` };
    t = applyNeeds(t, needs);
    const { targets: healthy, skipped } = await applyHealth(t);
    t = await applyStrategy(healthy, combo.strategy);
    return {
      targets: combo.singleAttempt ? t.slice(0, 1) : t,
      stopAfterFirst: combo.singleAttempt,
      label: combo.name,
      via: "combo",
      skippedTripped: skipped,
      error: t.length ? undefined : `Combo '${combo.name}' has no usable members (check that its providers/models are enabled and have keys).`,
    };
  }

  if (requested.includes("::")) {
    const [pid, ...rest] = requested.split("::");
    return direct(pid, rest.join("::"), requested);
  }
  for (const pid of c.ps.keys()) {
    if (requested.startsWith(pid + "/")) {
      const mid = requested.slice(pid.length + 1);
      if (c.byKey.has(`${pid}::${mid}`) || !c.ms.some((m) => m.modelId === requested)) return direct(pid, mid, requested);
    }
  }
  const bare = c.ms
    .filter((m) => m.modelId === requested && m.enabled && c.ps.get(m.providerId)?.enabled && m.type === kind)
    .sort((a, b) => c.ps.get(a.providerId)!.priority - c.ps.get(b.providerId)!.priority)[0];
  if (bare) return direct(bare.providerId, bare.modelId, requested);

  if (c.st.unknownModelFallback) {
    const dm = c.st.defaultModel;
    if (kind === "chat" && dm && dm !== "auto") {
      const p = await resolvePlan(dm, kind, needs);
      return { ...p, note: `Model '${requested}' is not configured here – routed to default '${dm}'.` };
    }
    const t = applyNeeds(defaultTargets(c, kind), needs);
    const { targets, skipped } = await applyHealth(t);
    return {
      targets,
      stopAfterFirst: false,
      label: "auto",
      via: "default",
      skippedTripped: skipped,
      note: `Model '${requested}' is not configured here – routed through the auto chain.`,
      error: t.length ? undefined : "No enabled models are ready.",
    };
  }
  return { targets: [], stopAfterFirst: false, label: requested, via: "direct", error: `Model '${requested}' was not found. Create a combo with that name or enable the model.` };
}

/* ----------------------------- failures ----------------------------- */

export function classify(t: Target, status: number | undefined, body: string, err?: unknown, url?: string): Failure {
  const base = { providerId: t.provider.id, providerName: t.provider.name, model: t.modelId, status, body: body?.slice(0, 1500), url };
  const msg = (() => {
    try {
      const j = JSON.parse(body);
      return String(j?.error?.message ?? j?.error ?? j?.message ?? j?.detail ?? body).slice(0, 400);
    } catch {
      return body.replace(/\s+/g, " ").slice(0, 300);
    }
  })();
  if (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    if (e?.name === "AbortError" || /timeout|aborted/i.test(e?.message ?? "")) return { ...base, kind: "timeout", reason: `No response within ${t.provider.timeoutSec}s (timeout) – the provider is slow or unreachable.` };
    const cause = e?.cause?.code || e?.cause?.message || e?.message;
    return { ...base, kind: "network", reason: `Network error: ${cause}. Check the base URL, your connection or whether the server is running.` };
  }
  const s = status ?? 0;
  if (/context|maximum.*tokens|too long|too many tokens|token limit|reduce the length/i.test(msg) && s >= 400 && s < 500)
    return { ...base, kind: "context", reason: `Context window exceeded: ${msg}` };
  if (s === 401 || s === 403) return { ...base, kind: "auth", reason: `Authentication failed (${s}): ${msg || "invalid or missing API key / insufficient permission"}` };
  if (s === 404) return { ...base, kind: "notfound", reason: `Not found (404): ${msg || "wrong base URL/path or unknown model id"}` };
  if (s === 402) return { ...base, kind: "rate", reason: `Free tier exhausted or payment required (402): ${msg}` };
  if (s === 429) return { ...base, kind: "rate", reason: `Rate limit or quota reached (429): ${msg}` };
  if (s >= 500) return { ...base, kind: "server", reason: `Upstream server error (${s}): ${msg}` };
  if (/tool|function/i.test(msg)) return { ...base, kind: "tools", reason: `Tool calling not supported (${s}): ${msg}` };
  if (/image|vision|multimodal/i.test(msg)) return { ...base, kind: "vision", reason: `Image input not supported (${s}): ${msg}` };
  return { ...base, kind: "badrequest", reason: `Request rejected (${s}): ${msg}` };
}

const retryable = (k: Failure["kind"]) => k === "server" || k === "network" || k === "timeout" || k === "empty";

/* ----------------------------- message adaptation ----------------------------- */

type Msg = { role: string; content: unknown; [k: string]: unknown };

export function adaptMessages(msgs: Msg[], row?: ModelRow): Msg[] {
  if (row?.caps?.vision !== false) return msgs;
  return msgs.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const parts = (m.content as { type: string; text?: string }[]).map((p) => (p.type === "image_url" ? { type: "text", text: "[An image was attached, but this model cannot see images.]" } : p));
    return { ...m, content: parts };
  });
}

/* ----------------------------- core call ----------------------------- */

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
  const onAbort = () => ac.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ac.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    return { res, clear: () => clearTimeout(timer) };
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

async function peekStream(res: Response, clear: () => void): Promise<{ ok: true; res: Response } | { ok: false; body: string; empty: boolean }> {
  const reader = res.body!.getReader();
  const first = await reader.read();
  clear();
  if (first.done) return { ok: false, body: "", empty: true };
  const txt = new TextDecoder().decode(first.value);
  if (/^\s*\{\s*"error"/.test(txt) || /^\s*data:\s*\{\s*"error"/.test(txt)) {
    let more = "";
    try {
      const r = await reader.read();
      if (!r.done) more = new TextDecoder().decode(r.value);
    } catch { /* ignore */ }
    return { ok: false, body: txt + more, empty: false };
  }
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(first.value);
    },
    async pull(c) {
      try {
        const r = await reader.read();
        if (r.done) c.close();
        else c.enqueue(r.value);
      } catch (e) {
        c.error(e);
      }
    },
    cancel(r) {
      return reader.cancel(r);
    },
  });
  return { ok: true, res: new Response(stream, { status: res.status, headers: res.headers }) };
}

export type RunOpts = {
  stream: boolean;
  signal?: AbortSignal;
  needs?: Needs;
  source?: string;
  onFallback?: (f: Failure, next?: Target) => void;
  onWait?: (sec: number, reason: string) => void;
  skipTools?: boolean;
  /** Enables native "thinking" traces for reasoning models (GLM, DeepSeek-R, o-series…). */
  thinking?: boolean;
  _round?: number;
};

export type RunResult = { res: Response; target: Target; failures: Failure[]; plan: Plan };

export async function runChat(requested: string, body: Record<string, unknown>, opts: RunOpts): Promise<RunResult> {
  const plan = await resolvePlan(requested, "chat", opts.needs);
  if (plan.error || !plan.targets.length) throw new RouterError(plan.error ?? "No models available.", 404);
  if (plan.note) await addLog("warn", opts.source ?? "router", plan.note, { requested });
  if (plan.skippedTripped?.length) {
    await addLog("warn", opts.source ?? "router", `Skipping ${plan.skippedTripped.join(", ")} – their circuit is open after repeated failures.`, { requested });
    opts.onFallback?.(
      { providerId: "", providerName: plan.skippedTripped.join(", "), model: "", kind: "skipped", reason: "Circuit open" },
      plan.targets[0],
    );
  }
  const failures: Failure[] = [];
  const src = opts.source ?? "router";
  for (let ti = 0; ti < plan.targets.length; ti++) {
    const t = plan.targets[ti];
    const p = t.provider;
    if (p.requiresKey && !p.apiKey?.trim()) {
      const f: Failure = { providerId: p.id, providerName: p.name, model: t.modelId, kind: "skipped", reason: `Skipped ${p.name}: API key is not set.` };
      failures.push(f);
      await addLog("warn", src, f.reason, { provider: p.id, model: t.modelId });
      opts.onFallback?.(f, plan.targets[ti + 1]);
      continue;
    }
    const single = plan.stopAfterFirst || p.singleAttempt || !!t.row?.singleAttempt;
    const attempts = single ? 1 : 1 + Math.max(0, Math.min(3, p.retries));
    let url = "";
    // The explicit output ceiling for this target. It is stated on every request so the
    // provider never applies its own (often tiny) default and cuts the answer off.
    let budget: OutputBudget | null = resolveOutputBudget(
      t.modelId,
      t.row?.contextLength ?? 0,
      estimateTokens(JSON.stringify(body.messages ?? [])),
      typeof body.max_tokens === "number" ? body.max_tokens : 0,
    );
    for (let a = 0; a < attempts; a++) {
      let f: Failure | null = null;
      const attemptStart = Date.now();
      try {
        url = providerUrl(p, p.chatPath);
        const payload: Record<string, unknown> = { ...(p.params ?? {}), ...body, model: t.modelId };
        payload.messages = adaptMessages(payload.messages as Msg[], t.row);
        // Always state the output budget explicitly. `max_tokens` is removed first so a
        // caller-supplied value cannot conflict with the resolved one.
        delete payload.max_tokens;
        delete payload.max_completion_tokens;
        if (budget) payload[budget.field] = budget.tokens;
        // Z.AI / GLM exposes its reasoning trace only when "thinking" is explicitly enabled.
        if (opts.thinking) {
          const zm = zaiModel(t.modelId);
          if (zm?.reasoning && /glm/i.test(t.modelId)) Object.assign(payload, zaiThinkingParams(true));
        }
        if (opts.stream) payload.stream = true;
        else delete payload.stream;
        const { res, clear } = await fetchWithTimeout(url, { method: "POST", headers: authHeaders(p), body: JSON.stringify(payload) }, p.timeoutSec * 1000, opts.signal);
        if (res.ok) {
          if (opts.stream && res.body && !(res.headers.get("content-type") ?? "").includes("application/json")) {
            const pk = await peekStream(res, clear);
            if (pk.ok) {
              if (failures.length) await addLog("warn", src, `Recovered via ${p.name} · ${t.modelId} after ${failures.length} failed attempt(s).`, { requested, failures: failures.map((x) => `${x.providerName}/${x.model}: ${x.reason}`) });
              void recordSuccess(p.id, Date.now() - attemptStart);
              return { res: pk.res, target: t, failures, plan };
            }
            f = pk.empty
              ? { providerId: p.id, providerName: p.name, model: t.modelId, kind: "empty", reason: "Provider returned an empty stream.", url }
              : classify(t, 200, pk.body, undefined, url);
          } else {
            clear();
            if (failures.length) await addLog("warn", src, `Recovered via ${p.name} · ${t.modelId} after ${failures.length} failed attempt(s).`, { requested });
            void recordSuccess(p.id, Date.now() - attemptStart);
            return { res, target: t, failures, plan };
          }
        } else {
          const text = await res.text().catch(() => "");
          clear();
          f = classify(t, res.status, text, undefined, url);
        }
      } catch (e) {
        if (opts.signal?.aborted) throw new RouterError("Request cancelled.", 499, failures);
        f = classify(t, undefined, "", e, url);
      }
      failures.push(f!);
      // The provider refused our output ceiling – retry with a smaller one before giving up.
      if (budget && isOutputBudgetRejection(f!.body ?? "", f!.status)) {
        const smaller = reduceOutputBudget(budget.tokens);
        await addLog("warn", src, `${p.name} · ${t.modelId}: refused an output ceiling of ${budget.tokens} tokens – ${smaller ? `retrying with ${smaller}` : "retrying without one"}.`, { requested, provider: p.id, model: t.modelId });
        budget = smaller ? { ...budget, tokens: smaller } : null;
        if (smaller) continue;
      }
      await addLog("error", src, `${p.name} · ${t.modelId}: ${f!.reason}`, { requested, provider: p.id, model: t.modelId, status: f!.status, url: f!.url, response: f!.body, attempt: a + 1, of: attempts });
      // Only genuine upstream problems count against the provider's health – a 404 for a missing
      // model or a rejected request is the caller's fault, not the provider's.
      if (f!.kind === "server" || f!.kind === "network" || f!.kind === "timeout") {
        void recordFailure(p.id, f!.reason);
      }
      if (!retryable(f!.kind) || a === attempts - 1) break;
      await sleep(500 * (a + 1));
    }
    const last = failures[failures.length - 1];
    if (plan.stopAfterFirst) break;
    opts.onFallback?.(last, plan.targets[ti + 1]);
  }
  // Everything is rate-limited with a short, explicit retry window → wait and retry instead of failing.
  const round = opts._round ?? 0;
  const real = failures.filter((f) => f.kind !== "skipped");
  if (round < 3 && real.length && real.every((f) => f.kind === "rate")) {
    // Providers usually state their own retry window: "retry after 41s", "try again in 60 seconds",
    // "Retry-After: 30". Parse all of them and wait for the shortest one that is actually usable.
    const waits = real
      .map((f) => {
        const blob = `${f.body ?? ""} ${f.reason}`;
        const m =
          blob.match(/(?:retry|try again|wait)[^0-9]{0,32}(\d+)\s*(?:s|sec|secs|seconds|m|min|mins|minutes)?/i) ??
          blob.match(/retry-after["'\s:=]+(\d+)/i);
        // "Retry in a second" carries no number at all.
        if (!m && /(?:retry|try again)[^.0-9]{0,20}\b(?:a|one) second/i.test(blob)) return 1;
        if (!m) return NaN;
        const n = Number(m[1]);
        if (Number.isNaN(n)) return NaN;
        const unit = (m[2] ?? "s").toLowerCase();
        return /m|min/.test(unit) ? n * 60 : n;
      })
      .filter((n) => !Number.isNaN(n) && n > 0);
    if (waits.length) {
      const w = Math.min(...waits) + 1;
      if (w <= 120) {
        await addLog("warn", src, `All providers are rate-limited – waiting ${w}s and retrying (${round + 1}/3).`, { requested });
        opts.onWait?.(w, real[0].reason);
        // The wait ends early if the caller gives up or the turn's budget runs out.
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, w * 1000);
          opts.signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
        });
        if (opts.signal?.aborted) throw new RouterError("Request cancelled.", 499, failures);
        return runChat(requested, body, { ...opts, _round: round + 1 });
      }
    }
  }
  const ctxOnly = failures.length > 0 && failures.every((f) => f.kind === "context" || f.kind === "skipped");
  const msg = failures.length
    ? `All ${failures.length} attempt(s) failed. ` + failures.slice(-4).map((f) => `${f.providerName}/${f.model}: ${f.reason}`).join(" | ")
    : "No usable provider.";
  throw new RouterError(msg, ctxOnly ? 413 : failures.some((f) => f.kind === "rate") ? 429 : 502, failures);
}

/* ----------------------------- stream parsing ----------------------------- */

export type ChatEvent =
  | { type: "text"; d: string }
  | { type: "think"; d: string }
  | { type: "tool"; index: number; id?: string; name?: string; args?: string }
  | { type: "finish"; reason: string }
  | { type: "usage"; prompt: number; completion: number };

export class ThinkSplitter {
  private inThink = false;
  private buf = "";
  push(s: string): { think: string; text: string } {
    this.buf += s;
    let think = "";
    let text = "";
    for (;;) {
      const tag = this.inThink ? "</think>" : "<think>";
      const i = this.buf.indexOf(tag);
      if (i >= 0) {
        const before = this.buf.slice(0, i);
        if (this.inThink) think += before;
        else text += before;
        this.buf = this.buf.slice(i + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      let keep = 0;
      for (let k = Math.min(tag.length - 1, this.buf.length); k > 0; k--) {
        if (tag.startsWith(this.buf.slice(this.buf.length - k))) {
          keep = k;
          break;
        }
      }
      const emit = this.buf.slice(0, this.buf.length - keep);
      if (this.inThink) think += emit;
      else text += emit;
      this.buf = this.buf.slice(this.buf.length - keep);
      break;
    }
    return { think, text };
  }
  flush() {
    const out = this.buf;
    this.buf = "";
    return this.inThink ? { think: out, text: "" } : { think: "", text: out };
  }
}

export async function* streamEvents(res: Response): AsyncGenerator<ChatEvent> {
  const ts = new ThinkSplitter();
  const ct = res.headers.get("content-type") ?? "";
  const handleChoice = function* (ch: Record<string, any>, delta: Record<string, any>): Generator<ChatEvent> {
    const r = delta?.reasoning_content ?? delta?.reasoning ?? delta?.thinking;
    if (typeof r === "string" && r) yield { type: "think", d: r };
    if (typeof delta?.content === "string" && delta.content) {
      const o = ts.push(delta.content);
      if (o.think) yield { type: "think", d: o.think };
      if (o.text) yield { type: "text", d: o.text };
    } else if (Array.isArray(delta?.content)) {
      for (const part of delta.content) if (part?.text) yield { type: "text", d: String(part.text) };
    }
    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        yield { type: "tool", index: tc.index ?? 0, id: tc.id, name: tc.function?.name, args: tc.function?.arguments };
      }
    }
    if (delta?.function_call?.name || delta?.function_call?.arguments) {
      yield { type: "tool", index: 0, name: delta.function_call.name, args: delta.function_call.arguments };
    }
    if (ch?.finish_reason) yield { type: "finish", reason: String(ch.finish_reason) };
  };
  const handleJson = function* (j: Record<string, any>): Generator<ChatEvent> {
    if (j?.error) throw new Error(String(j.error?.message ?? JSON.stringify(j.error)));
    const ch = j?.choices?.[0];
    if (ch) {
      const d = ch.delta ?? ch.message ?? {};
      yield* handleChoice(ch, d);
      if (ch.message && !ch.finish_reason) yield { type: "finish", reason: "stop" };
    }
    if (j?.usage) yield { type: "usage", prompt: j.usage.prompt_tokens ?? 0, completion: j.usage.completion_tokens ?? 0 };
  };
  if (ct.includes("application/json")) {
    const j = await res.json();
    if (j?.choices?.[0]?.message?.tool_calls) {
      j.choices[0].message.tool_calls = j.choices[0].message.tool_calls.map((tc: any, i: number) => ({ ...tc, index: i }));
    }
    yield* handleJson(j);
    const f = ts.flush();
    if (f.think) yield { type: "think", d: f.think };
    if (f.text) yield { type: "text", d: f.text };
    return;
  }
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finished = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n/)) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(buf.indexOf("\n", idx) + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let j: Record<string, any>;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      for (const ev of handleJson(j)) {
        if (ev.type === "finish") finished = true;
        yield ev;
      }
    }
  }
  const f = ts.flush();
  if (f.think) yield { type: "think", d: f.think };
  if (f.text) yield { type: "text", d: f.text };
  if (!finished) yield { type: "finish", reason: "stop" };
}

/* ----------------------------- helpers ----------------------------- */

export async function completeText(requested: string, messages: Msg[], opts: { signal?: AbortSignal; maxTokens?: number; source?: string; temperature?: number } = {}) {
  const body: Record<string, unknown> = { messages, temperature: opts.temperature ?? 0.4 };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  const r = await runChat(requested, body, { stream: false, signal: opts.signal, source: opts.source ?? "utility" });
  const j = await r.res.json();
  const text: string = j?.choices?.[0]?.message?.content ?? "";
  return { text: text.replace(/<think>[\s\S]*?<\/think>/g, "").trim(), target: r.target };
}

export function targetLabel(t: Target) {
  return { provider: t.provider.id, providerName: t.provider.name, model: t.modelId, display: t.row?.name || t.modelId };
}

/* ----------------------------- model discovery ----------------------------- */

export type Discovered = { id: string; name?: string; type: string; caps: ModelCaps; ctx?: number; free: boolean };

export async function fetchProviderModels(p: Provider): Promise<Discovered[]> {
  if (!p.modelsPath) throw new Error(`${p.name} has no models endpoint configured. Add models manually or set a Models path.`);
  const url = providerUrl(p, p.modelsPath);
  const { res, clear } = await fetchWithTimeout(url, { headers: authHeaders(p) }, Math.max(15, p.timeoutSec) * 1000);
  clear();
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 300)}`);
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`Models endpoint did not return JSON: ${text.slice(0, 200)}`);
  }
  const arr: any[] = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : Array.isArray(j?.result) ? j.result : [];
  if (!arr.length) throw new Error("No models found in the response – unrecognised format.");
  const out: Discovered[] = [];
  for (const x of arr) {
    if (typeof x === "string") {
      out.push({ id: x, type: inferType(x), caps: inferCaps(x), free: false });
      continue;
    }
    let id: string = String(x.id ?? x.name ?? x.slug ?? x.model ?? "");
    if (!id) continue;
    id = id.replace(/^models\//, "");
    const display = x.display_name ?? x.displayName ?? (x.name && x.name !== id ? x.name : undefined);
    const type = inferType(id, x);
    const caps = inferCaps(id, x);
    if (Array.isArray(x.supportedGenerationMethods) && !x.supportedGenerationMethods.includes("generateContent") && type === "chat") continue;
    const ctx = x.context_length ?? x.context_window?.tokens ?? (typeof x.context_window === "number" ? x.context_window : undefined) ?? x.inputTokenLimit ?? x.top_provider?.context_length ?? x.max_context_length;
    const free = id.endsWith(":free") || (x.pricing && Number(x.pricing.prompt) === 0 && Number(x.pricing.completion) === 0) || x.tier === "anonymous";
    out.push({ id, name: typeof display === "string" ? display : undefined, type, caps, ctx: typeof ctx === "number" ? ctx : undefined, free: !!free });
  }
  return out;
}

/* ----------------------------- capability tests ----------------------------- */

function crc32(buf: Buffer) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
export function solidPng(r: number, g: number, b: number, w = 32, h = 32) {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export async function callTarget(t: Target, body: Record<string, unknown>, stream = false, timeoutSec?: number) {
  const url = providerUrl(t.provider, t.provider.chatPath);
  const payload = { ...(t.provider.params ?? {}), ...body, model: t.modelId, ...(stream ? { stream: true } : {}) };
  const { res, clear } = await fetchWithTimeout(url, { method: "POST", headers: authHeaders(t.provider), body: JSON.stringify(payload) }, (timeoutSec ?? t.provider.timeoutSec) * 1000);
  clear();
  return res;
}

export const CHAT_TESTS = ["chat", "stream", "vision", "tools", "reasoning", "json"] as const;

export async function testChatModel(t: Target, tests: string[]) {
  const results: Record<string, { ok: boolean; note?: string; ms?: number }> = {};
  const caps: ModelCaps = { ...(t.row?.caps ?? {}) };
  const run = async (name: string, fn: () => Promise<{ ok: boolean; note?: string }>) => {
    const s = Date.now();
    try {
      const r = await fn();
      results[name] = { ...r, ms: Date.now() - s };
    } catch (e) {
      const f = classify(t, undefined, "", e);
      results[name] = { ok: false, note: f.reason, ms: Date.now() - s };
    }
  };
  const simple = async (body: Record<string, unknown>) => {
    const res = await callTarget(t, body, false, Math.min(90, t.provider.timeoutSec));
    const text = await res.text();
    if (!res.ok) return { error: classify(t, res.status, text).reason } as const;
    let j: any;
    try {
      j = JSON.parse(text);
    } catch {
      return { error: "Non-JSON response" } as const;
    }
    return { j } as const;
  };
  if (tests.includes("chat")) {
    await run("chat", async () => {
      const r = await simple({ messages: [{ role: "user", content: "Reply with exactly one word: pong" }] });
      if ("error" in r) return { ok: false, note: r.error };
      const m = r.j?.choices?.[0]?.message;
      const c = String(m?.content ?? "");
      if (m?.reasoning_content || m?.reasoning) caps.reasoning = true;
      return c.trim() || m?.reasoning ? { ok: true, note: c.slice(0, 60) } : { ok: false, note: "Empty reply" };
    });
  }
  if (tests.includes("stream")) {
    await run("stream", async () => {
      const res = await callTarget(t, { messages: [{ role: "user", content: "Count: 1 2 3" }] }, true, Math.min(90, t.provider.timeoutSec));
      if (!res.ok) return { ok: false, note: classify(t, res.status, await res.text()).reason };
      let n = 0;
      for await (const ev of streamEvents(res)) if (ev.type === "text" || ev.type === "think") n++;
      caps.streaming = n > 0;
      return { ok: n > 0, note: n ? `${n} chunks` : "No streamed chunks" };
    });
  }
  if (tests.includes("vision")) {
    await run("vision", async () => {
      const png = solidPng(255, 0, 0).toString("base64");
      const r = await simple({ messages: [{ role: "user", content: [{ type: "text", text: "What is the dominant colour of this image? Answer with one word." }, { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] }] });
      if ("error" in r) {
        caps.vision = false;
        return { ok: false, note: r.error };
      }
      const c = String(r.j?.choices?.[0]?.message?.content ?? "").toLowerCase();
      const ok = /red|crimson|scarlet/.test(c);
      caps.vision = ok;
      return { ok, note: ok ? "Saw the red image" : `Answer: ${c.slice(0, 60)}` };
    });
  }
  if (tests.includes("tools")) {
    await run("tools", async () => {
      const r = await simple({
        messages: [{ role: "user", content: "What is the weather in Paris? Use the get_weather tool." }],
        tools: [{ type: "function", function: { name: "get_weather", description: "Get weather for a city", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } }],
        tool_choice: "auto",
      });
      if ("error" in r) {
        caps.tools = false;
        return { ok: false, note: r.error };
      }
      const calls = r.j?.choices?.[0]?.message?.tool_calls;
      const ok = Array.isArray(calls) && calls.length > 0;
      caps.tools = ok;
      return { ok, note: ok ? `Called ${calls[0]?.function?.name}` : "Model answered without calling the tool" };
    });
  }
  if (tests.includes("reasoning")) {
    await run("reasoning", async () => {
      const r = await simple({ messages: [{ role: "user", content: "What is 17 * 23? Think step by step." }] });
      if ("error" in r) return { ok: false, note: r.error };
      const m = r.j?.choices?.[0]?.message;
      const has = !!(m?.reasoning_content || m?.reasoning || /<think>/.test(String(m?.content ?? "")));
      caps.reasoning = has;
      return { ok: has, note: has ? "Exposes a reasoning trace" : "No separate reasoning trace" };
    });
  }
  if (tests.includes("json")) {
    await run("json", async () => {
      const r = await simple({ messages: [{ role: "user", content: 'Return a JSON object {"ok": true}' }], response_format: { type: "json_object" } });
      if ("error" in r) {
        caps.json = false;
        return { ok: false, note: r.error };
      }
      const c = String(r.j?.choices?.[0]?.message?.content ?? "");
      let ok = false;
      try {
        JSON.parse(c.replace(/```json|```/g, ""));
        ok = true;
      } catch { /* */ }
      caps.json = ok;
      return { ok, note: ok ? "Valid JSON" : "Invalid JSON" };
    });
  }
  const ok = Object.values(results).every((r) => r.ok) || (results.chat?.ok ?? Object.values(results).some((r) => r.ok));
  return { results, caps, ok };
}

export async function updateModelRow(id: number, patch: Partial<ModelRow>) {
  await db.update(models).set(patch).where(eq(models.id, id));
}
