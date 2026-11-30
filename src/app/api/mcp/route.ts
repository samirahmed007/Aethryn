import { json, bad, wrap } from "@/lib/api";
import { getSettings, setSettings } from "@/lib/store";
import { connectServer, disconnectAll, serverStatuses, type McpServerConfig } from "@/lib/mcp";
import { MCP_PRESETS, presetToConfig } from "@/lib/mcp-presets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function configs(): McpServerConfig[] {
  const raw = (globalThis as typeof globalThis & { __aethMcpConfig?: McpServerConfig[] }).__aethMcpConfig;
  return raw ?? [];
}

export const GET = wrap(async () => {
  const st = await getSettings();
  const list = (st as unknown as { mcpServers?: McpServerConfig[] }).mcpServers ?? [];
  const statuses = serverStatuses(list);
  // Merge the configuration back in so the UI can render the URL/command of each server.
  const merged = statuses.map((s) => ({ ...s, ...(list.find((c) => c.id === s.id) ?? {}) }));
  const presets = MCP_PRESETS.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    tools: p.tools,
    free: p.free,
    needsToken: !!p.keyEnv,
    keyEnv: p.keyEnv,
    keyUrl: p.keyUrl,
    category: p.category,
  }));
  return json({ configs: list, statuses: merged, presets });
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  const st = await getSettings();
  const list = ((st as unknown as { mcpServers?: McpServerConfig[] }).mcpServers ?? []).slice();
  const action = String(b.action ?? "");

  if (action === "add") {
    if (!b.id || !b.name) return bad("An id and a name are required.");
    if (!b.transport) return bad("A transport is required.");
    const cfg: McpServerConfig = {
      id: String(b.id).replace(/[^a-z0-9_]/gi, "_"),
      name: String(b.name),
      transport: b.transport === "stdio" ? "stdio" : "http",
      url: b.url ? String(b.url) : undefined,
      command: b.command ? String(b.command) : undefined,
      args: Array.isArray(b.args) ? b.args.map(String) : undefined,
      env: b.env && typeof b.env === "object" ? b.env : undefined,
      headers: b.headers && typeof b.headers === "object" ? b.headers : undefined,
      enabled: b.enabled !== false,
      timeoutMs: Number(b.timeoutMs) || 30_000,
    };
    const i = list.findIndex((x) => x.id === cfg.id);
    if (i >= 0) list[i] = cfg;
    else list.push(cfg);
    await setSettings({ mcpServers: list } as never);
    const st2 = await connectServer(cfg);
    return json({ ok: true, status: st2 });
  }

  if (action === "add-preset") {
    const preset = MCP_PRESETS.find((p) => p.id === b.id);
    if (!preset) return bad("Unknown built-in MCP server.");
    const token = b.token ? String(b.token) : "";
    if (preset.keyEnv && !token) return bad(`${preset.name} needs an API token.`);
    const cfg = presetToConfig(preset, token);
    const i = list.findIndex((x) => x.id === cfg.id);
    if (i >= 0) list[i] = cfg;
    else list.push(cfg);
    await setSettings({ mcpServers: list } as never);
    const st2 = await connectServer(cfg);
    return json({ ok: st2.connected, status: st2, error: st2.error });
  }

  if (action === "connect") {
    const cfg = list.find((x) => x.id === b.id);
    if (!cfg) return bad("Unknown MCP server.");
    const st2 = await connectServer(cfg);
    return json({ ok: st2.connected, status: st2 });
  }

  if (action === "remove") {
    const next = list.filter((x) => x.id !== b.id);
    await setSettings({ mcpServers: next } as never);
    return json({ ok: true });
  }

  if (action === "disconnect") {
    disconnectAll();
    return json({ ok: true });
  }

  return bad("Unknown action.");
});
