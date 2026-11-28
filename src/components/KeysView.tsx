"use client";
import { useEffect, useState } from "react";
import { KeyRound, Plus, Eye, EyeOff, Trash2, Globe, Terminal, Shield } from "lucide-react";
import { useApp } from "./AppData";
import { CopyBtn, Empty, PageHeader, Tabs, Toggle, cx, useToast } from "./ui";
import { api, ago } from "@/lib/client";
import type { ApiKey } from "@/lib/types";

export function KeysView() {
  const { combos } = useApp();
  const toast = useToast();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [shown, setShown] = useState<Set<number>>(new Set());
  const [origin, setOrigin] = useState(() => (typeof window !== "undefined" ? window.location.origin : ""));
  const [model, setModel] = useState("auto");
  const [keyId, setKeyId] = useState<number | null>(null);
  const [polling, setPolling] = useState<number | null>(null);
  const [tab, setTab] = useState("claude");
  const load = () => api<ApiKey[]>("/api/keys").then(setKeys);
  useEffect(() => {
    load();
  }, []);
  const patch = async (id: number, body: Record<string, unknown>) => {
    try {
      await api(`/api/keys/${id}`, { method: "PATCH", json: body });
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };
  const key = keys.find((k) => k.id === keyId) ?? keys.find((k) => k.enabled) ?? keys[0];
  const K = key?.key ?? "YOUR_AETHRYN_KEY";
  const enabledCombos = combos.filter((c) => c.enabled);
  const base = origin || "http://localhost:3000";

  const snippets: Record<string, { label: string; lang: string; code: string }> = {
    claude: { label: "Claude Code", lang: "bash", code: `# Claude Code CLI / Desktop – use any routed model
export ANTHROPIC_BASE_URL="${base}"
export ANTHROPIC_AUTH_TOKEN="${K}"
export ANTHROPIC_MODEL="${model}"
export ANTHROPIC_SMALL_FAST_MODEL="${model}"
claude

# Windows PowerShell:
# $env:ANTHROPIC_BASE_URL="${base}"; $env:ANTHROPIC_AUTH_TOKEN="${K}"; $env:ANTHROPIC_MODEL="${model}"; claude` },
    cline: { label: "Cline / Kilo / Roo", lang: "text", code: `API Provider:   OpenAI Compatible
Base URL:       ${base}/v1
API Key:        ${K}
Model ID:       ${model}
(Supports image input + tool calling when the routed model does.)` },
    vscode: { label: "VS Code · Continue", lang: "yaml", code: `# ~/.continue/config.yaml
models:
  - name: Aethryn ${model}
    provider: openai
    model: ${model}
    apiBase: ${base}/v1
    apiKey: ${K}
    roles: [chat, edit, apply]` },
    codex: { label: "Codex / OpenAI SDK", lang: "bash", code: `export OPENAI_BASE_URL="${base}/v1"
export OPENAI_API_KEY="${K}"
# model: ${model}

python - <<'PY'
from openai import OpenAI
c = OpenAI(base_url="${base}/v1", api_key="${K}")
r = c.chat.completions.create(model="${model}", messages=[{"role":"user","content":"Hello"}])
print(r.choices[0].message.content)
PY` },
    curl: { label: "cURL", lang: "bash", code: `# Chat (OpenAI format)
curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer ${K}" -H "Content-Type: application/json" \\
  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}],"stream":false}'

# Chat (Anthropic Messages format)
curl ${base}/v1/messages \\
  -H "x-api-key: ${K}" -H "anthropic-version: 2023-06-01" -H "Content-Type: application/json" \\
  -d '{"model":"${model}","max_tokens":1024,"messages":[{"role":"user","content":"Hello"}]}'

# Image
curl ${base}/v1/images/generations -H "Authorization: Bearer ${K}" -H "Content-Type: application/json" \\
  -d '{"model":"auto","prompt":"a neon city at night","size":"1024x1024","response_format":"url"}'

# Video
curl ${base}/v1/videos/generations -H "Authorization: Bearer ${K}" -H "Content-Type: application/json" \\
  -d '{"model":"auto","prompt":"a drone shot over mountains","duration":5,"aspect_ratio":"16:9"}'` },
  };
  const sn = snippets[tab];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-7">
        <PageHeader icon={<KeyRound size={20} />} title="API & Gateway" subtitle="Use Aethryn as a drop-in OpenAI + Anthropic compatible gateway for any CLI, desktop app or editor extension." />

        <section className="card space-y-4 p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Globe size={16} className="text-accent2" /> Endpoints</h3>
          <div className="grid gap-3 md:grid-cols-2">
            {[
              ["OpenAI-compatible base URL", `${base}/v1`, "Cline, Kilo, Roo, Continue, Cursor, Codex, SDKs"],
              ["Anthropic-compatible base URL", base, "Claude Code CLI / Desktop (adds /v1/messages)"],
            ].map(([l, v, h]) => (
              <div key={l} className="rounded-xl bg-panel2 p-3.5">
                <div className="mb-1.5 text-[11.5px] font-semibold text-muted">{l}</div>
                <div className="flex items-center gap-2"><code className="min-w-0 flex-1 break-all font-mono text-[13px] text-accent2">{v}</code><CopyBtn text={v} /></div>
                <div className="hint">{h}</div>
              </div>
            ))}
          </div>
          <div><label className="label">Public base origin (change when using a LAN IP, tunnel or domain)</label><input className="input font-mono" value={origin} onChange={(e) => setOrigin(e.target.value.replace(/\/$/, ""))} /></div>
          <div className="text-[12px] text-muted">Also available: <code>/v1/models</code> · <code>/v1/chat/completions</code> · <code>/v1/messages</code> · <code>/v1/messages/count_tokens</code> · <code>/v1/images/generations</code> · <code>/v1/videos/generations</code></div>
        </section>

        <section className="card space-y-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold">Your API keys</h3>
            <button className="btn btn-primary btn-sm" onClick={async () => { const name = prompt("Key name (e.g. Claude Code laptop)", "New key"); if (name === null) return; await api("/api/keys", { json: { name } }); await load(); toast("Key generated"); }}><Plus size={14} /> Generate key</button>
          </div>
          {!keys.length && <Empty title="No keys" hint="Generate a key to authenticate external tools." />}
          {keys.map((k) => (
            <div key={k.id} className={cx("rounded-xl bg-panel2 p-3", !k.enabled && "opacity-60")}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-[140px] flex-1">
                  <div className="text-[13px] font-semibold">{k.name}</div>
                  <div className="text-[11px] text-faint">{k.requests} requests · {k.lastUsedAt ? `used ${ago(k.lastUsedAt)}` : "never used"} · created {ago(k.createdAt)}</div>
                </div>
                <code className="min-w-0 max-w-full flex-[2] break-all rounded-lg bg-panel px-2.5 py-1.5 font-mono text-[12px]">{shown.has(k.id) ? k.key : k.key.slice(0, 9) + "•".repeat(24)}</code>
                <div className="flex items-center gap-1.5">
                  <button className="btn btn-icon btn-sm" title={shown.has(k.id) ? "Hide" : "Show"} onClick={() => setShown((s) => { const n = new Set(s); if (n.has(k.id)) n.delete(k.id); else n.add(k.id); return n; })}>{shown.has(k.id) ? <EyeOff size={14} /> : <Eye size={14} />}</button>
                  <CopyBtn text={k.key} />
                  <Toggle small on={k.enabled} onChange={async (v) => { await api(`/api/keys/${k.id}`, { method: "PATCH", json: { enabled: v } }); load(); }} label="Enable key" />
                  <button className="btn btn-icon btn-sm btn-danger" title="Delete" onClick={async () => { if (confirm(`Delete key “${k.name}”? Tools using it will stop working.`)) { await api(`/api/keys/${k.id}`, { method: "DELETE" }); load(); } }}><Trash2 size={14} /></button>
                </div>
              </div>
              <button className="mt-2 flex items-center gap-1.5 text-[11.5px] font-medium text-accent2 hover:underline" onClick={() => setPolling((p) => (p === k.id ? null : k.id))}>
                <Shield size={12} /> Policies, limits &amp; quotas
              </button>
              {polling === k.id && (
                <div className="mt-3 grid gap-3 rounded-xl bg-panel p-3.5 sm:grid-cols-2">
                  <label className="sm:col-span-2">
                    <span className="label">Allowed models (comma separated · empty = all)</span>
                    <input className="input font-mono !text-[12px]" value={k.allowedModels ?? ""} onChange={(e) => patch(k.id, { allowedModels: e.target.value })} placeholder="glm-4.7-flash, gpt-4o" />
                  </label>
                  <label className="sm:col-span-2">
                    <span className="label">Blocked models (comma separated)</span>
                    <input className="input font-mono !text-[12px]" value={k.blockedModels ?? ""} onChange={(e) => patch(k.id, { blockedModels: e.target.value })} placeholder="gpt-5, o3" />
                  </label>
                  <label>
                    <span className="label">Requests / minute</span>
                    <input className="input" inputMode="numeric" value={k.rpmLimit ?? 0} onChange={(e) => patch(k.id, { rpmLimit: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
                  </label>
                  <label>
                    <span className="label">Requests / day</span>
                    <input className="input" inputMode="numeric" value={k.dailyRequestLimit ?? 0} onChange={(e) => patch(k.id, { dailyRequestLimit: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
                  </label>
                  <label>
                    <span className="label">Tokens / day</span>
                    <input className="input" inputMode="numeric" value={k.dailyTokenLimit ?? 0} onChange={(e) => patch(k.id, { dailyTokenLimit: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
                  </label>
                  <label className="flex items-end gap-2 pb-2 text-[12.5px]">
                    <Toggle small on={k.freeOnly ?? false} onChange={(v) => patch(k.id, { freeOnly: v })} /> Only allow free models
                  </label>
                  <div className="hint sm:col-span-2">Limits are enforced by the gateway on every request and return a 429 when exceeded.</div>
                </div>
              )}
            </div>
          ))}
        </section>

        <section className="card space-y-3 p-5">
          <h3 className="text-[14px] font-semibold">Model IDs for other platforms</h3>
          <p className="text-[12.5px] text-muted">Enabled combo models are exposed as ordinary model names. Copy an ID and paste it as the “model” in any tool.</p>
          <div className="space-y-2">
            <ModelRow id="auto" sub="Global auto fallback chain" active={model === "auto"} onUse={() => setModel("auto")} />
            {enabledCombos.map((c) => <ModelRow key={c.id} id={c.name} sub={`${c.kind} · ${c.members.length} models · ${c.strategy}`} active={model === c.name} onUse={() => setModel(c.name)} />)}
            {!enabledCombos.length && <div className="text-[12.5px] text-faint">No enabled combos – create one in Combos &amp; Chains.</div>}
          </div>
          <p className="hint">You can also address any single model as <code>providerId/modelId</code> (see <code>/v1/models</code>).</p>
        </section>

        <section className="card space-y-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Terminal size={16} className="text-accent2" /> Ready-to-paste setup</h3>
            <div className="flex gap-2">
              <select className="input !w-auto" value={model} onChange={(e) => setModel(e.target.value)}><option value="auto">auto</option>{enabledCombos.map((c) => <option key={c.id}>{c.name}</option>)}</select>
              <select className="input !w-auto" value={key?.id ?? ""} onChange={(e) => setKeyId(Number(e.target.value))}>{keys.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
            </div>
          </div>
          <Tabs value={tab} onChange={setTab} tabs={Object.entries(snippets).map(([id, s]) => ({ id, label: s.label }))} />
          <div className="relative">
            <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-all rounded-xl bg-panel2 p-4 font-mono text-[12.5px] leading-relaxed">{sn.code}</pre>
            <div className="absolute right-2 top-2"><CopyBtn text={sn.code} label="Copy" /></div>
          </div>
        </section>
      </div>
    </div>
  );
}

function ModelRow({ id, sub, active, onUse }: { id: string; sub: string; active: boolean; onUse: () => void }) {
  return (
    <div className={cx("flex flex-wrap items-center gap-3 rounded-xl px-3.5 py-3", active ? "bg-accent/10 ring-1 ring-accent/30" : "bg-panel2")}>
      <div className="min-w-0 flex-1">
        <code className="select-all break-all font-mono text-[14px] font-semibold text-accent2">{id}</code>
        <div className="text-[11.5px] text-faint">{sub}</div>
      </div>
      <button className="btn btn-sm" onClick={onUse}>{active ? "Selected in snippets" : "Use in snippets"}</button>
      <CopyBtn text={id} label="Copy ID" />
    </div>
  );
}
