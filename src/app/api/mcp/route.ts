import { json, bad, wrap } from "@/lib/api";
import { getSettings, setSettings } from "@/lib/store";
import { connectServer, disconnectAll, serverStatuses, type McpServerConfig } from "@/lib/mcp";

export const dynamic = "force-dynamic";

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
  return json({ configs: list, statuses: merged });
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
