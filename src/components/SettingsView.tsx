"use client";
import { useEffect, useState } from "react";
import { Settings as Cog, Save, Monitor, Search, Bot, Palette, Sparkles, Info, Terminal, Brain, Zap, Plug, Trash2, FolderTree } from "lucide-react";
import { useApp } from "./AppData";
import { ModelPicker } from "./ModelPicker";
import { CopyBtn, PageHeader, Toggle, cx, useToast } from "./ui";
import { InstallButton } from "./pwa";
import { api } from "@/lib/client";
import type { AppSettings } from "@/lib/types";
import { Logo } from "./Logo";

type McpStatus = { id: string; name: string; enabled: boolean; connected: boolean; tools: { name: string }[]; error?: string; transport?: "http" | "stdio"; url?: string; command?: string; args?: string[]; cached?: boolean; lastError?: string };

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-panel2 px-4 py-3"><div className="min-w-0 flex-1"><div className="text-[13px] font-semibold">{title}</div>{hint && <div className="hint !mt-0.5">{hint}</div>}</div><div>{children}</div></div>
  );
}

export function SettingsView() {
  const { settings, saveSettings, workspaceRoot } = useApp();
  const toast = useToast();
  const [d, setD] = useState<AppSettings | null>(null);
  const [mcpRows, setMcpRows] = useState<McpStatus[]>([]);
  const [presetRows, setPresetRows] = useState<{ id: string; name: string; description: string; tools: string[]; free: boolean; needsToken: boolean; keyEnv?: string }[]>([]);
  const [presetTokens, setPresetTokens] = useState<Record<string, string>>({});
  const [mcpForm, setMcpForm] = useState({ id: "", name: "", transport: "http" as "http" | "stdio", url: "", command: "", args: "" });
  const loadMcp = async () => {
    try {
      const r = await api<{ statuses: McpStatus[]; presets?: { id: string; name: string; description: string; tools: string[]; free: boolean; needsToken: boolean; keyEnv?: string }[] }>("/api/mcp");
      setMcpRows(r.statuses);
      if (r.presets) setPresetRows(r.presets);
    } catch { /* ignore */ }
  };
  useEffect(() => {
    if (settings && !d) {
      const t = setTimeout(() => setD(settings), 0);
      return () => clearTimeout(t);
    }
  }, [settings, d]);
  useEffect(() => {
    const t = setTimeout(() => loadMcp(), 0);
    return () => clearTimeout(t);
  }, []);
  if (!d) return <div className="p-8"><div className="skeleton h-40" /></div>;
  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setD({ ...d, [k]: v });
  const dirty = JSON.stringify(d) !== JSON.stringify(settings);
  const num = (k: keyof AppSettings, v: string) => set(k, (Number(v.replace(/\D/g, "")) || 0) as never);
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 p-4 pb-28 md:p-7">
        <PageHeader icon={<Cog size={20} />} title="Settings" subtitle="Defaults, agent behaviour, web search and desktop integration." />

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Palette size={16} className="text-accent2" /> Appearance &amp; defaults</h3>
          <Row title="Theme"><select className="input !w-32" value={d.theme} onChange={(e) => set("theme", e.target.value)}><option value="dark">Dark</option><option value="light">Light</option></select></Row>
          <Row title="Default chat model" hint="Used when no model is chosen and for titles / prompt enhancement."><ModelPicker value={d.defaultModel} onChange={(v) => set("defaultModel", v)} align="right" /></Row>
          <Row title="Default image model"><ModelPicker type="image" value={d.defaultImageModel} onChange={(v) => set("defaultImageModel", v)} includeAuto={false} placeholder="Auto" align="right" /></Row>
          <Row title="Default video model"><ModelPicker type="video" value={d.defaultVideoModel} onChange={(v) => set("defaultVideoModel", v)} includeAuto={false} placeholder="Auto" align="right" /></Row>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Bot size={16} className="text-accent2" /> Agent &amp; long output</h3>
          <Row title="Agent max steps" hint="Tool-use iterations per request. You can always say “continue”."><input className="input !w-24" inputMode="numeric" value={d.agentMaxSteps} onChange={(e) => num("agentMaxSteps", e.target.value)} /></Row>
          <Row title="Auto-continue limit" hint="When a provider cuts a reply at its token limit, Aethryn silently continues up to this many times so output is never truncated."><input className="input !w-24" inputMode="numeric" value={d.maxContinuations} onChange={(e) => num("maxContinuations", e.target.value)} /></Row>
          <Row title="Allow shell commands" hint="Lets the agent and Workspace terminal run commands (npm, pip, python…)."><Toggle on={d.shellEnabled} onChange={(v) => set("shellEnabled", v)} /></Row>
          <Row title="Allow network tools" hint="Lets the agent call web_search, fetch_url and spawn_agent."><Toggle on={d.networkEnabled} onChange={(v) => set("networkEnabled", v)} /></Row>
          <Row title="Command timeout (seconds)"><input className="input !w-24" inputMode="numeric" value={d.commandTimeoutSec} onChange={(e) => num("commandTimeoutSec", e.target.value)} /></Row>
          <div><label className="label">Global system prompt (added to every Playground chat)</label><textarea className="input" rows={3} value={d.systemPrompt} onChange={(e) => set("systemPrompt", e.target.value)} placeholder="e.g. Prefer TypeScript. Be concise." /></div>
          <div className="hint">Workspace directory: <code className="text-accent2">{workspaceRoot}</code> (override with env <code>AETHRYN_WORKSPACE</code>)</div>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><FolderTree size={16} className="text-accent2" /> Workspace &amp; local environment</h3>
          <Row title="Let the agent use the local environment" hint="Off by default. When on, the agent works in the folder below instead of its chat sandbox – the same freedom a local coding agent has.">
            <Toggle on={d.agentLocalAccess} onChange={(v) => set("agentLocalAccess", v)} />
          </Row>
          {d.agentLocalAccess && (
            <>
              <div>
                <label className="label">Folder the agent is allowed to use</label>
                <input
                  className="input font-mono !text-[12.5px]"
                  value={d.agentLocalRoot}
                  onChange={(e) => set("agentLocalRoot", e.target.value)}
                  placeholder="C:\\Users\\you\\projects"
                />
                <div className="hint">Leave it empty to use your home folder. Every path the agent touches is resolved inside this folder – anything outside it is rejected.</div>
              </div>
              <div className="rounded-xl border border-warn/40 bg-warn/10 p-3 text-[12px] leading-relaxed text-warn">
                The agent can create, edit and delete real files here. Point it at a folder you are happy to let it change, and keep using chat sandboxes for everything else.
              </div>
            </>
          )}
          <Row title="Save assistant code into the workspace" hint="Adds a “Save to workspace” action to every answer that contains code, filing it under the conversation title.">
            <Toggle on={d.autoSaveFiles} onChange={(v) => set("autoSaveFiles", v)} />
          </Row>
          <Row title="Show the side workspace panel" hint="Opens the file tree, code editor, preview, terminal and publishing next to the conversation.">
            <Toggle on={d.workspaceDock} onChange={(v) => set("workspaceDock", v)} />
          </Row>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Brain size={16} className="text-accent2" /> Agentic workflow</h3>
          <Row title="Enable sub-agents" hint="Lets the agent delegate to specialists (research, explore, plan, review, verify) via spawn_agent."><Toggle on={d.subAgentsEnabled} onChange={(v) => set("subAgentsEnabled", v)} /></Row>
          <Row title="Verify before final answer" hint="An independent verifier challenges every completed task before Aethryn answers."><Toggle on={d.verifyBeforeFinal} onChange={(v) => set("verifyBeforeFinal", v)} /></Row>
          <Row title="Always show reasoning traces" hint="Enables the thinking trace for reasoning models (GLM, DeepSeek-R, o-series) even when Thinking mode is off."><Toggle on={d.thinkingMode} onChange={(v) => set("thinkingMode", v)} /></Row>
          <div className="hint">Skills live in <b>Skills &amp; Agents</b>. The agent loads a skill only when its description matches the task — the same progressive-disclosure pattern Claude Code uses.</div>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Zap size={16} className="text-accent2" /> Routing &amp; cost</h3>
          <Row title="Auto chain strategy" hint="How the global fallback chain is ordered.">
            <select className="input !w-44" value={d.autoChainStrategy} onChange={(e) => set("autoChainStrategy", e.target.value)}>
              <option value="fallback">Ordered fallback</option>
              <option value="round-robin">Round-robin</option>
              <option value="random">Random</option>
              <option value="fastest">Fastest (by measured latency)</option>
              <option value="cheapest">Cheapest (by live pricing)</option>
              <option value="healthiest">Healthiest (by success rate)</option>
            </select>
          </Row>
          <Row title="Prefer free models" hint="Biases routing towards zero-cost models such as GLM-4.7-Flash."><Toggle on={d.preferFreeModels} onChange={(v) => set("preferFreeModels", v)} /></Row>
          <Row title="Response cache" hint="Caches identical non-streaming requests. Great for repeated prompts and free-tier models."><Toggle on={d.cacheEnabled} onChange={(v) => set("cacheEnabled", v)} /></Row>
          {d.cacheEnabled && <Row title="Cache TTL (seconds)"><input className="input !w-24" inputMode="numeric" value={d.cacheTtlSec} onChange={(e) => num("cacheTtlSec", e.target.value)} /></Row>}
          <div className="hint">The router also keeps a per-provider health score and opens a circuit after repeated upstream failures, skipping a dead provider automatically until it recovers.</div>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Search size={16} className="text-accent2" /> Web search</h3>
          <Row title="Search engine" hint="“Auto” uses Tavily/Brave/SearXNG if configured, otherwise free Bing → DuckDuckGo → Wikipedia (no key)."><select className="input !w-36" value={d.searchEngine} onChange={(e) => set("searchEngine", e.target.value)}><option value="auto">Auto</option><option value="tavily">Tavily</option><option value="brave">Brave</option><option value="searxng">SearXNG</option></select></Row>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label">Tavily API key (optional)</label><input className="input font-mono" type="password" value={d.tavilyKey} onChange={(e) => set("tavilyKey", e.target.value)} /></div>
            <div><label className="label">Brave Search API key (optional)</label><input className="input font-mono" type="password" value={d.braveKey} onChange={(e) => set("braveKey", e.target.value)} /></div>
            <div className="sm:col-span-2"><label className="label">SearXNG URL (optional)</label><input className="input font-mono" value={d.searxngUrl} onChange={(e) => set("searxngUrl", e.target.value)} placeholder="https://searx.example.org" /></div>
          </div>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Sparkles size={16} className="text-accent2" /> Gateway security</h3>
          <Row title="Require API key for /v1 endpoints" hint="Turn off only on a trusted local machine."><Toggle on={d.requireGatewayKey} onChange={(v) => set("requireGatewayKey", v)} /></Row>
        </section>

        <section className="card space-y-4 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Monitor size={16} className="text-accent2" /> Install &amp; desktop tray</h3>
          <Row title="Install as an app (PWA)" hint="Works on Android, iOS (Add to Home Screen), Windows, macOS and Linux."><InstallButton /></Row>
          <div className="rounded-xl bg-panel2 p-4 text-[12.5px] text-muted">
            <p className="mb-2 flex items-start gap-2"><Info size={15} className="mt-0.5 flex-none text-info" /> A browser PWA cannot live in the system tray by itself. For true tray behaviour (keeps the server running when the window is closed, <b className="text-fg">Open</b> / <b className="text-fg">Exit</b> menu) use the bundled desktop launcher:</p>
            <pre className="overflow-x-auto rounded-lg bg-panel p-3 font-mono text-[12px] text-fg">{`# 1. build once
npm run build
# 2. start the tray launcher (starts the server, shows the tray icon)
node desktop/aethryn-tray.js

# Windows: double-click desktop/start-windows.vbs (no console window)
# macOS/Linux: ./desktop/start-unix.sh`}</pre>
            <div className="mt-2 flex items-center gap-2"><CopyBtn text="node desktop/aethryn-tray.js" label="Copy command" /><span className="hint !mt-0">Tray menu: Open Aethryn (app window) · Open in browser · Copy gateway URL · Exit completely</span></div>
            <p className="mt-2">Then install the PWA from <code className="text-accent2">{origin}</code>; closing its window leaves Aethryn running in the tray, and the tray menu reopens it.</p>
          </div>
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Plug size={16} className="text-accent2" /> MCP servers</h3>
          <p className="text-[12.5px] text-muted">Connect any <a href="https://modelcontextprotocol.io" target="_blank" rel="noreferrer" className="text-accent2 underline">Model Context Protocol</a> server and its tools are added to the agent&rsquo;s tool belt &ndash; in the Playground as well as in Agent mode.</p>

          {/* Built-in catalogue */}
          <div className="rounded-xl bg-panel2 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12.5px] font-semibold">Built-in servers</span>
              <span className="text-[11px] text-faint">Free &middot; switch on the ones you want</span>
            </div>
            {presetRows.map((p) => {
              const on = mcpRows.some((m) => m.id === p.id);
              return (
                <div key={p.id} className="flex flex-wrap items-center gap-3 border-t border-line/60 py-2.5 first:border-0">
                  <div className="min-w-[180px] flex-1">
                    <div className="flex items-center gap-2 text-[13px] font-semibold">
                      {p.name}
                      {p.free ? <span className="badge badge-green text-[9.5px]">free</span> : <span className="badge badge-amber text-[9.5px]">key</span>}
                    </div>
                    <div className="text-[11.5px] leading-snug text-muted">{p.description}</div>
                    <div className="mt-1 flex flex-wrap gap-1">{p.tools.slice(0, 5).map((t) => <span key={t} className="rounded bg-panel px-1.5 py-0.5 font-mono text-[9.5px] text-faint">{t}</span>)}</div>
                  </div>
                  {p.needsToken && (
                    <input className="input !h-8 w-full max-w-[190px] text-[12px]" type="password" placeholder={p.keyEnv ?? "API token"} value={presetTokens[p.id] ?? ""} onChange={(e) => setPresetTokens({ ...presetTokens, [p.id]: e.target.value })} />
                  )}
                  <button
                    className={cx("btn btn-sm", on && "!bg-accent/15 !text-accent2")}
                    onClick={async () => {
                      if (on) {
                        await api("/api/mcp", { json: { action: "remove", id: p.id } });
                        toast(`${p.name} disabled`);
                      } else {
                        const r = await api<{ ok: boolean; error?: string }>("/api/mcp", { json: { action: "add-preset", id: p.id, token: presetTokens[p.id] ?? "" } });
                        if (r.ok) toast(`${p.name} enabled`);
                        else toast(r.error ?? "Could not enable the server", "err");
                      }
                      loadMcp();
                    }}
                  >
                    {on ? "Disable" : "Enable"}
                  </button>
                </div>
              );
            })}
          </div>

          {mcpRows.map((m) => (
            <div key={m.id} className="rounded-xl bg-panel2 p-3.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-[150px] flex-1">
                  <div className="text-[13px] font-semibold">{m.name || m.id}</div>
                  <div className="text-[11px] text-faint">{m.transport === "http" ? m.url : `${m.command} ${(m.args ?? []).join(" ")}`}</div>
                </div>
                <span className={cx("badge", m.connected ? "badge-green" : m.cached ? "badge-blue" : m.error ? "badge-red" : "badge")}>
                  {m.connected ? `${m.tools.length} tools · live` : m.cached ? `${m.tools.length} tools · cached` : m.error ? "error" : "not connected"}
                </span>
                <button className="btn btn-sm" onClick={async () => { await api("/api/mcp", { json: { action: "connect", id: m.id } }); loadMcp(); }}>Connect</button>
                <button
                  className="btn btn-sm"
                  title="Connect, time the handshake and list the tools"
                  onClick={async () => {
                    const r = await api<{ ok: boolean; message?: string; ms?: number; tools?: { name: string }[]; error?: string }>("/api/mcp", { json: { action: "test", id: m.id } });
                    if (r.ok) toast(`${m.name || m.id} answered in ${r.ms ?? 0} ms${r.tools?.length ? ` · ${r.tools.length} tools` : ""}${r.message ? ` · ${r.message}` : ""}`, "ok");
                    else toast(r.error || r.message || "The server did not answer.", "err");
                    loadMcp();
                  }}
                >
                  Test
                </button>
                <button className="btn btn-icon btn-sm btn-danger" onClick={async () => { await api("/api/mcp", { json: { action: "remove", id: m.id } }); loadMcp(); }}><Trash2 size={13} /></button>
              </div>
              {m.error && <div className="mt-2 text-[11.5px] text-danger">{m.error}</div>}
              {!m.error && m.lastError && !m.connected && <div className="mt-2 text-[11.5px] text-warn">Last attempt: {m.lastError}</div>}
              {m.cached && !m.connected && (
                <div className="mt-2 text-[11.5px] text-faint">
                  The server is asleep, so the tools it offered last time are kept. The agent can still
                  call them here; on a serverless host the connection itself cannot be held open.
                </div>
              )}
              {!!m.tools.length && <div className="mt-2 flex flex-wrap gap-1.5">{m.tools.map((t) => <span key={t.name} className="badge badge-blue font-mono text-[10px]">mcp__{m.id}__{t.name}</span>)}</div>}
            </div>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <span className="label">Name</span>
              <input className="input" value={mcpForm.name} onChange={(e) => setMcpForm({ ...mcpForm, name: e.target.value })} placeholder="My tools" />
            </label>
            <label>
              <span className="label">Transport</span>
              <select className="input" value={mcpForm.transport} onChange={(e) => setMcpForm({ ...mcpForm, transport: e.target.value as "http" | "stdio" })}><option value="http">Streamable HTTP</option><option value="stdio">stdio</option></select>
            </label>
            <label>
              <span className="label">Server id (prefix for tool names)</span>
              <input className="input font-mono" value={mcpForm.id} onChange={(e) => setMcpForm({ ...mcpForm, id: e.target.value.replace(/[^a-z0-9_]/gi, "_") })} placeholder="mytools" />
            </label>
            {mcpForm.transport === "http" ? (
              <label className="sm:col-span-2">
                <span className="label">Server URL</span>
                <input className="input font-mono" value={mcpForm.url} onChange={(e) => setMcpForm({ ...mcpForm, url: e.target.value })} placeholder="https://example.com/mcp" />
              </label>
            ) : (
              <>
                <label>
                  <span className="label">Command</span>
                  <input className="input font-mono" value={mcpForm.command} onChange={(e) => setMcpForm({ ...mcpForm, command: e.target.value })} placeholder="npx" />
                </label>
                <label>
                  <span className="label">Arguments (space separated)</span>
                  <input className="input font-mono" value={mcpForm.args} onChange={(e) => setMcpForm({ ...mcpForm, args: e.target.value })} placeholder="-y @modelcontextprotocol/server-filesystem ." />
                </label>
              </>
            )}
          </div>
          <button className="btn btn-primary" onClick={async () => { await api("/api/mcp", { json: { action: "add", ...mcpForm, args: mcpForm.args ? mcpForm.args.split(/\s+/).filter(Boolean) : [] } }); setMcpForm({ id: "", name: "", transport: "http", url: "", command: "", args: "" }); loadMcp(); toast("MCP server added"); }}>Add &amp; connect</button>
        </section>

        <section className="card flex items-center gap-4 p-5">
          <Logo size={52} />
          <div><div className="text-[15px] font-bold">Aethryn</div><div className="text-[12.5px] text-muted">Premium multi-provider AI router · v1.1</div><div className="mt-0.5 flex items-center gap-1.5 text-[12.5px]"><Terminal size={12} className="text-accent2" /> Designed &amp; developed by <b>Samir Uddin Ahmed</b></div></div>
        </section>
      </div>
      {dirty && (
        <div className="anim-up fixed inset-x-0 bottom-14 z-30 flex justify-center px-4">
          <div className="glass flex items-center gap-3 rounded-2xl px-4 py-2.5 shadow-2xl ring-1 ring-line2">
            <span className="text-[12.5px] text-muted">Unsaved changes</span>
            <button className="btn btn-sm" onClick={() => setD(settings)}>Discard</button>
            <button className="btn btn-primary btn-sm" onClick={async () => { await saveSettings(d); toast("Settings saved"); }}><Save size={13} /> Save</button>
          </div>
        </div>
      )}
    </div>
  );
}
