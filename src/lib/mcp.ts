/**
 * Minimal Model Context Protocol (MCP) client.
 *
 * MCP is the open standard for giving an agent access to external tools, resources and
 * prompts. Aethryn can connect to any MCP server and expose its tools to the agent alongside
 * the built-in ones.
 *
 * Two transports are supported:
 *  - **streamable HTTP** – `POST` JSON-RPC to the server URL (the modern MCP transport).
 *  - **stdio** – spawn the command and speak JSON-RPC over its stdin/stdout.
 *
 * Configuration lives in the settings table so it can be edited from the UI, and each server
 * is namespaced `mcp__<server>__<tool>` so it can never collide with a built-in tool.
 */

import { spawn, type ChildProcess } from "node:child_process";

export type McpServerConfig = {
  /** Stable id, used as the tool prefix. */
  id: string;
  name: string;
  transport: "http" | "stdio";
  /** HTTP URL for the `http` transport. */
  url?: string;
  /** Command + args for the `stdio` transport. */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled: boolean;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
};

export type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type McpServerStatus = {
  id: string;
  name: string;
  enabled: boolean;
  connected: boolean;
  tools: McpTool[];
  error?: string;
};

type RpcResult = { result?: unknown; error?: { code: number; message: string } };

type PendingCall = { resolve: (r: RpcResult) => void; timer: ReturnType<typeof setTimeout> };

type ServerState = {
  /** Monotonic request counter. */
  id: number;
  proc?: ChildProcess;
  tools: McpTool[];
  connected: boolean;
  error?: string;
  /** Partial stdout buffer – MCP stdio frames are newline-delimited JSON. */
  buffer: string;
  /** Calls waiting for a response, keyed by request id. */
  pending: Map<number, PendingCall>;
  /** The session header a streamable-HTTP server may hand out. */
  sessionId?: string;
  /** Whatever the server printed on stderr – usually the most useful error text. */
  stderr?: string;
};

const g = globalThis as typeof globalThis & { __aethMcp?: Map<string, ServerState> };
const state = (g.__aethMcp ??= new Map());

const DEFAULT_TIMEOUT = 30_000;

function rpcId(rec: ServerState) {
  return ++rec.id;
}

/* ------------------------------------------------------------------ */
/*  Process launch                                                      */
/* ------------------------------------------------------------------ */

/**
 * Spawn an MCP server over stdio.
 *
 * On Windows `npx` and friends are `.cmd` shims, which Node refuses to execute without a
 * shell, so the command is resolved to its `.cmd` form and the arguments are quoted.
 */
function spawnServer(cfg: McpServerConfig): ChildProcess {
  const isWindows = process.platform === "win32";
  // Windows arguments go through cmd.exe, so anything with a space, a quote or a backslash
  // (every Windows path has one) has to be quoted.
  const quote = (a: string) => (isWindows && /[\s"^&|<>\\]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
  const command = cfg.command ?? "";
  if (!command) throw new Error("No command configured for this stdio MCP server.");
  const args = (cfg.args ?? []).map(quote);
  return spawn(isWindows ? `${command}.cmd` : command, args, {
    env: { ...process.env, ...(cfg.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
    shell: isWindows,
    windowsHide: true,
  });
}

/* ------------------------------------------------------------------ */
/*  HTTP transport                                                     */
/* ------------------------------------------------------------------ */

/**
 * Read the JSON-RPC answer out of an MCP response.
 *
 * A streamable-HTTP server may answer with a single JSON body or with an SSE stream, and the
 * answer can be in any of the frames – it is not always the first one.
 */
function parseRpcBody(text: string, id: number): RpcResult {
  const candidates: string[] = [];
  const trimmed = text.trim();
  if (trimmed) candidates.push(trimmed);
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t.startsWith("data:")) candidates.push(t.slice(5).trim());
  }
  for (const c of candidates) {
    if (!c || c === "[DONE]") continue;
    try {
      const j = JSON.parse(c) as RpcResult & { id?: number };
      // A notification carries no answer; keep looking.
      if (j.id === undefined || j.id === id) return j;
    } catch {
      /* not a JSON frame */
    }
  }
  return { error: { code: -1, message: "MCP server returned a response that could not be understood" } };
}

async function httpCall(cfg: McpServerConfig, method: string, params: unknown, id: number): Promise<RpcResult> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), cfg.timeoutMs ?? DEFAULT_TIMEOUT);
  const rec = state.get(cfg.id);
  try {
    const res = await fetch(cfg.url!, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(rec?.sessionId ? { "mcp-session-id": rec.sessionId } : {}),
        ...(cfg.headers ?? {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: ac.signal,
    });
    const sid = res.headers.get("mcp-session-id");
    if (sid && rec) rec.sessionId = sid;
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { error: { code: res.status, message: `HTTP ${res.status} from the MCP server${body ? `: ${body.slice(0, 200)}` : ""}` } };
    }
    // A notification is answered with 202 and no body.
    if (res.status === 202) return { result: {} };
    const text = await res.text();
    return parseRpcBody(text, id);
  } catch (e) {
    const msg = (e as Error).name === "AbortError" ? `The MCP server did not answer within ${Math.round((cfg.timeoutMs ?? DEFAULT_TIMEOUT) / 1000)}s` : (e as Error).message;
    return { error: { code: -1, message: msg } };
  } finally {
    clearTimeout(timer);
  }
}

/** Tell an HTTP MCP server that the handshake is complete. */
async function httpNotify(cfg: McpServerConfig, method: string, params: unknown): Promise<void> {
  const rec = state.get(cfg.id);
  try {
    await fetch(cfg.url!, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(rec?.sessionId ? { "mcp-session-id": rec.sessionId } : {}),
        ...(cfg.headers ?? {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
    });
  } catch {
    /* a server that does not want the notification is still usable */
  }
}

/* ------------------------------------------------------------------ */
/*  stdio transport                                                    */
/* ------------------------------------------------------------------ */

/**
 * Read newline-delimited JSON-RPC frames off the server's stdout.
 *
 * Frames can be split across chunks, so the partial trailing line is kept in a buffer until
 * its newline arrives.
 */
function pumpStdout(rec: ServerState) {
  rec.buffer += "";
  const feed = (chunk: string) => {
    rec.buffer += chunk;
    let nl: number;
    while ((nl = rec.buffer.indexOf("\n")) >= 0) {
      const line = rec.buffer.slice(0, nl).trim();
      rec.buffer = rec.buffer.slice(nl + 1);
      if (!line || !line.startsWith("{")) continue;
      try {
        const j = JSON.parse(line) as RpcResult & { id?: number };
        if (typeof j.id !== "number") continue; // a notification – nothing to answer
        const p = rec.pending.get(j.id);
        if (!p) continue;
        rec.pending.delete(j.id);
        clearTimeout(p.timer);
        p.resolve(j);
      } catch {
        /* not a complete frame – ignore */
      }
    }
  };
  rec.proc?.stdout?.on("data", (b: Buffer) => feed(b.toString("utf8")));
  rec.proc?.stderr?.on("data", (b: Buffer) => {
    const s = b.toString("utf8").trim();
    if (s) rec.stderr = s.slice(0, 800);
  });
}

function failPending(rec: ServerState, message: string) {
  for (const [, p] of rec.pending) {
    clearTimeout(p.timer);
    p.resolve({ error: { code: -1, message } });
  }
  rec.pending.clear();
}

async function stdioCall(cfg: McpServerConfig, method: string, params: unknown, id: number): Promise<RpcResult> {
  const rec = state.get(cfg.id);
  if (!rec?.proc?.stdin) return { error: { code: -1, message: "MCP process is not running" } };
  return new Promise<RpcResult>((resolve) => {
    const timer = setTimeout(() => {
      rec.pending.delete(id);
      resolve({ error: { code: -1, message: `MCP call '${method}' timed out after ${Math.round((cfg.timeoutMs ?? DEFAULT_TIMEOUT) / 1000)}s` } });
    }, cfg.timeoutMs ?? DEFAULT_TIMEOUT);
    rec.pending.set(id, { resolve, timer });
    try {
      rec.proc!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    } catch (e) {
      rec.pending.delete(id);
      clearTimeout(timer);
      resolve({ error: { code: -1, message: (e as Error).message } });
    }
  });
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

export async function connectServer(cfg: McpServerConfig): Promise<McpServerStatus> {
  const rec = state.get(cfg.id) ?? { tools: [], connected: false, id: 0, buffer: "", pending: new Map() };
  state.set(cfg.id, rec);

  // A server that is already connected is reused as-is.
  if (rec.connected && rec.proc) {
    return { id: cfg.id, name: cfg.name, enabled: cfg.enabled, connected: true, tools: rec.tools };
  }

  try {
    if (cfg.transport === "stdio") {
      if (!rec.proc) {
        const proc = spawnServer(cfg);
        rec.proc = proc;
        pumpStdout(rec);
        proc.on("exit", (code) => {
          failPending(rec, `MCP process exited with code ${code}`);
          rec.connected = false;
          rec.proc = undefined;
        });
        proc.on("error", (e) => {
          failPending(rec, `MCP process failed: ${e.message}`);
          rec.connected = false;
          rec.error = e.message;
          rec.proc = undefined;
        });
      }
      const init = await stdioCall(cfg, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "aethryn", version: "1.1.0" },
      }, rpcId(rec));
      if (init.error) throw new Error(init.error.message);
      rec.proc?.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    } else {
      const init = await httpCall(cfg, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "aethryn", version: "1.1.0" },
      }, rpcId(rec));
      if (init.error) throw new Error(init.error.message);
      // The handshake is only complete once the client says so.
      await httpNotify(cfg, "notifications/initialized", {});
    }

    const list = cfg.transport === "stdio"
      ? await stdioCall(cfg, "tools/list", {}, rpcId(rec))
      : await httpCall(cfg, "tools/list", {}, rpcId(rec));
    if (list.error) throw new Error(list.error.message);
    const raw = (list.result as { tools?: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] })?.tools ?? [];
    rec.tools = raw.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? { type: "object", properties: {} } }));
    rec.connected = true;
    // Remember the tool list, so the next request knows what this server offers even before
    // it has been contacted again.
    void writeCache(cfg.id, rec.tools);
    rec.error = undefined;
    return { id: cfg.id, name: cfg.name, enabled: true, connected: true, tools: rec.tools };
  } catch (e) {
    rec.connected = false;
    rec.error = rec.stderr ? `${(e as Error).message} · ${rec.stderr.slice(0, 300)}` : (e as Error).message;
    return { id: cfg.id, name: cfg.name, enabled: cfg.enabled, connected: false, tools: rec.tools, error: rec.error };
  }
}

/**
 * Connect every enabled server that is not connected yet.
 *
 * The engine calls this at the start of a turn so a user only has to tick a server on – there
 * is no separate "connect" step to forget.
 */
export async function ensureConnected(configs: McpServerConfig[], timeoutMs = 20_000): Promise<McpServerStatus[]> {
  const wanted = configs.filter((c) => c.enabled);
  const results: McpServerStatus[] = [];
  await Promise.all(
    wanted.map(async (cfg) => {
      const rec = state.get(cfg.id);
      if (rec?.connected) {
        results.push({ id: cfg.id, name: cfg.name, enabled: true, connected: true, tools: rec.tools });
        return;
      }
      // Connecting a stdio server can take a while the first time (npx downloads the package).
      const effective: McpServerConfig = { ...cfg, timeoutMs: cfg.timeoutMs ?? timeoutMs };
      const st = await connectServer(effective);
      results.push(st);
    }),
  );
  return results;
}

export async function callTool(cfg: McpServerConfig, tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
  // The server may be asleep – a new instance, or one that was restarted. Connect it again
  // and read the state as it is *after* the reconnect, not before it.
  if (!state.get(cfg.id)?.connected) {
    const st = await connectServer(cfg);
    if (!st.connected) return { ok: false, output: `MCP server '${cfg.name}' is not connected: ${st.error ?? "unknown error"}` };
  }
  const rec = state.get(cfg.id)!;
  const params = { name: tool, arguments: args ?? {} };
  const res = rec.proc
    ? await stdioCall(cfg, "tools/call", params, rpcId(rec))
    : await httpCall(cfg, "tools/call", params, rpcId(rec));
  if (res.error) return { ok: false, output: `MCP error ${res.error.code}: ${res.error.message}` };
  const result = res.result as { content?: { type: string; text?: string }[]; isError?: boolean } | undefined;
  const text = (result?.content ?? [])
    .map((c) => {
      if (c.type === "text") return c.text ?? "";
      if (c.type === "image") return "[image returned by the MCP server]";
      if (c.type === "resource") return "[resource returned by the MCP server]";
      return `[${c.type}]`;
    })
    .join("\n");
  return { ok: !result?.isError, output: text || "(no output)" };
}

/* ------------------------------------------------------------------ */
/*  The tool cache                                                       */
/* ------------------------------------------------------------------ */

/**
 * The last known tool list of every server.
 *
 * A serverless deployment starts with nothing: every request is a fresh instance, so an MCP
 * server has to be contacted again for every turn. That is slow, and a server that is briefly
 * unavailable would silently change what the model can call. The tool list is therefore
 * cached in the settings, so the tool belt stays the same from one turn to the next – and the
 * model is not confused by a tool that appears and disappears.
 */
type ToolCache = Record<string, { tools: McpTool[]; at: number }>;

async function readCache(): Promise<ToolCache> {
  try {
    const { getSettings } = await import("./store");
    const st = await getSettings();
    const raw = (st as unknown as { mcpToolCache?: ToolCache }).mcpToolCache;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

async function writeCache(id: string, tools: McpTool[]): Promise<void> {
  try {
    const { getSettings, setSettings } = await import("./store");
    const cache = await readCache();
    cache[id] = { tools, at: Date.now() };
    await setSettings({ mcpToolCache: cache } as never);
  } catch {
    /* the cache is an optimisation, never a requirement */
  }
}

/** The tool list of a server as it was last seen. */
export async function cachedTools(id: string): Promise<McpTool[]> {
  const cache = await readCache();
  return cache[id]?.tools ?? [];
}

/** Every MCP tool the agent may call, namespaced for the model.
 *
 * A server that is connected right now reports its live tools; a server that is not is
 * represented by its cached tools, so the tool belt does not change between turns. The call
 * itself reconnects the server if it has to.
 */
export async function listMcpTools(configs: McpServerConfig[]): Promise<{ cfg: McpServerConfig; tool: McpTool; qualified: string }[]> {
  const out: { cfg: McpServerConfig; tool: McpTool; qualified: string }[] = [];
  const cache = await readCache();
  for (const cfg of configs.filter((c) => c.enabled)) {
    const rec = state.get(cfg.id);
    const tools = rec?.connected ? rec.tools : (cache[cfg.id]?.tools ?? []);
    for (const tool of tools) {
      out.push({ cfg, tool, qualified: `mcp__${cfg.id}__${tool.name}` });
    }
  }
  return out;
}

export function disconnectAll(): void {
  for (const rec of state.values()) {
    try {
      failPending(rec, "MCP server disconnected");
      rec.proc?.kill();
    } catch {
      /* ignore */
    }
  }
  state.clear();
}

export function serverStatuses(configs: McpServerConfig[]): McpServerStatus[] {
  return configs.map((c) => {
    const rec = state.get(c.id);
    return {
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      connected: !!rec?.connected,
      tools: rec?.tools ?? [],
      error: rec?.error,
    };
  });
}
