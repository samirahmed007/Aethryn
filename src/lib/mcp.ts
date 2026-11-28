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

const g = globalThis as typeof globalThis & {
  __aethMcp?: Map<string, { proc?: ChildProcess; tools: McpTool[]; connected: boolean; error?: string; id: number }>;
};
const state = (g.__aethMcp ??= new Map());

const DEFAULT_TIMEOUT = 30_000;

function rpcId(state: { id: number }) {
  return ++state.id;
}

/* ------------------------------------------------------------------ */
/*  HTTP transport                                                     */
/* ------------------------------------------------------------------ */

async function httpCall(cfg: McpServerConfig, method: string, params: unknown, id: number): Promise<RpcResult> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), cfg.timeoutMs ?? DEFAULT_TIMEOUT);
  try {
    const res = await fetch(cfg.url!, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(cfg.headers ?? {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: ac.signal,
    });
    if (!res.ok) return { error: { code: res.status, message: `HTTP ${res.status} from MCP server` } };
    const text = await res.text();
    // Streamable HTTP may answer with SSE frames.
    const line = text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim() ?? text;
    try {
      return JSON.parse(line) as RpcResult;
    } catch {
      return { error: { code: -1, message: "MCP server returned a non-JSON response" } };
    }
  } catch (e) {
    return { error: { code: -1, message: (e as Error).message } };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/*  stdio transport                                                    */
/* ------------------------------------------------------------------ */

async function stdioCall(cfg: McpServerConfig, method: string, params: unknown, id: number): Promise<RpcResult> {
  const rec = state.get(cfg.id);
  if (!rec?.proc) return { error: { code: -1, message: "MCP process is not running" } };
  return new Promise<RpcResult>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve({ error: { code: -1, message: "MCP call timed out" } });
    }, cfg.timeoutMs ?? DEFAULT_TIMEOUT);

    const onData = (buf: Buffer) => {
      const text = buf.toString("utf8");
      for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("{")) continue;
        try {
          const j = JSON.parse(t);
          if (j.id === id) {
            cleanup();
            resolve(j as RpcResult);
            return;
          }
        } catch {
          /* partial frame – wait for more */
        }
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      rec.proc!.stdout?.off("data", onData);
    };
    rec.proc!.stdout?.on("data", onData);
    rec.proc!.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

export async function connectServer(cfg: McpServerConfig): Promise<McpServerStatus> {
  const rec = state.get(cfg.id) ?? { tools: [], connected: false, id: 0 };
  state.set(cfg.id, rec);
  try {
    if (cfg.transport === "stdio") {
      if (!rec.proc) {
        const proc = spawn(cfg.command!, cfg.args ?? [], {
          env: { ...process.env, ...(cfg.env ?? {}) },
          stdio: ["pipe", "pipe", "pipe"],
          shell: process.platform === "win32",
        });
        rec.proc = proc;
        proc.on("exit", () => {
          rec.connected = false;
          rec.proc = undefined;
        });
      }
      const init = await stdioCall(cfg, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "aethryn", version: "1.1.0" },
      }, rpcId(rec));
      if (init.error) throw new Error(init.error.message);
      rec.proc!.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    } else {
      const init = await httpCall(cfg, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "aethryn", version: "1.1.0" },
      }, rpcId(rec));
      if (init.error) throw new Error(init.error.message);
    }
    const list = cfg.transport === "stdio"
      ? await stdioCall(cfg, "tools/list", {}, rpcId(rec))
      : await httpCall(cfg, "tools/list", {}, rpcId(rec));
    if (list.error) throw new Error(list.error.message);
    const raw = (list.result as { tools?: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] })?.tools ?? [];
    rec.tools = raw.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? { type: "object", properties: {} } }));
    rec.connected = true;
    rec.error = undefined;
    return { id: cfg.id, name: cfg.name, enabled: true, connected: true, tools: rec.tools };
  } catch (e) {
    rec.connected = false;
    rec.error = (e as Error).message;
    return { id: cfg.id, name: cfg.name, enabled: cfg.enabled, connected: false, tools: rec.tools, error: rec.error };
  }
}

export async function callTool(cfg: McpServerConfig, tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; output: string }> {
  const rec = state.get(cfg.id);
  if (!rec?.connected) {
    const st = await connectServer(cfg);
    if (!st.connected) return { ok: false, output: `MCP server '${cfg.name}' is not connected: ${st.error ?? "unknown error"}` };
  }
  const params = { name: tool, arguments: args ?? {} };
  const res = rec!.proc
    ? await stdioCall(cfg, "tools/call", params, rpcId(rec!))
    : await httpCall(cfg, "tools/call", params, rpcId(rec!));
  if (res.error) return { ok: false, output: `MCP error ${res.error.code}: ${res.error.message}` };
  const result = res.result as { content?: { type: string; text?: string }[]; isError?: boolean } | undefined;
  const text = (result?.content ?? [])
    .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`))
    .join("\n");
  return { ok: !result?.isError, output: text || "(no output)" };
}

/** Every MCP tool currently connected, namespaced for the model. */
export async function listMcpTools(configs: McpServerConfig[]): Promise<{ cfg: McpServerConfig; tool: McpTool; qualified: string }[]> {
  const out: { cfg: McpServerConfig; tool: McpTool; qualified: string }[] = [];
  for (const cfg of configs.filter((c) => c.enabled)) {
    const rec = state.get(cfg.id);
    if (!rec?.connected) continue;
    for (const tool of rec.tools) {
      out.push({ cfg, tool, qualified: `mcp__${cfg.id}__${tool.name}` });
    }
  }
  return out;
}

export function disconnectAll(): void {
  for (const rec of state.values()) {
    try {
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
