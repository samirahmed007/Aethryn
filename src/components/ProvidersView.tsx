"use client";
import { useEffect, useMemo, useState } from "react";
import { Plus, Server, Eye, EyeOff, RefreshCw, PlugZap, Trash2, ExternalLink, Save, Power, PowerOff, KeyRound, Zap, Info, Wand2 } from "lucide-react";
import { Chevron, Disclosure } from "./icons";
import { useApp } from "./AppData";
import { Checkbox, Empty, PageHeader, PanelToggle, SearchBox, Spinner, Toggle, cx, useToast } from "./ui";
import { ModelTable } from "./ModelTable";
import { api, useLocalStorage } from "@/lib/client";
import { CATEGORY_LABEL } from "@/lib/catalog";
import type { P } from "@/lib/types";

const CAT_ORDER = ["free-nokey", "free-key", "media", "paid", "local", "custom"];

const BLANK: Partial<P> = {
  name: "", baseUrl: "", apiKey: "", requiresKey: true, authType: "bearer", authHeader: "Authorization", authPrefix: "Bearer ", headers: {}, chatPath: "/chat/completions", modelsPath: "/models",
  imagePath: "/images/generations", videoPath: "", imageAdapter: "none", videoAdapter: "none", params: {}, adapterConfig: {}, timeoutSec: 120, retries: 1, singleAttempt: false, enabled: true, priority: 90, notes: "", description: "", website: "",
};

export function providerState(p: P, enabledModels: number): { label: string; cls: string; dot: string } {
  if (!p.enabled) return { label: "Disabled", cls: "badge", dot: "bg-faint" };
  if (p.requiresKey && !p.apiKey) return { label: "Needs key", cls: "badge-amber", dot: "bg-warn" };
  if (!enabledModels) return { label: "No models", cls: "badge-amber", dot: "bg-warn" };
  return { label: "Ready", cls: "badge-green", dot: "bg-accent" };
}

export function ProvidersView() {
  const { providers, models, loaded, setProviders, reload } = useApp();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [listOpen, setListOpen] = useLocalStorage("aeth.prov.list", true);
  const [mobileDetail, setMobileDetail] = useState(false);

  const counts = useMemo(() => {
    const m = new Map<string, { on: number; all: number }>();
    for (const x of models) {
      const c = m.get(x.providerId) ?? { on: 0, all: 0 };
      c.all++;
      if (x.enabled) c.on++;
      m.set(x.providerId, c);
    }
    return m;
  }, [models]);

  const grouped = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const list = providers.filter((p) => !ql || `${p.name} ${p.description} ${p.baseUrl}`.toLowerCase().includes(ql));
    return CAT_ORDER.map((c) => ({ c, items: list.filter((p) => p.category === c) })).filter((g) => g.items.length);
  }, [providers, q]);

  useEffect(() => {
    if (active || !providers.length) return;
    const t = setTimeout(() => setActive(providers[0].id), 0);
    return () => clearTimeout(t);
  }, [providers, active]);

  const setEnabled = async (ids: string[], enabled: boolean) => {
    setProviders((ps) => ps.map((p) => (ids.includes(p.id) ? { ...p, enabled } : p)));
    await Promise.all(ids.map((id) => api(`/api/providers/${id}`, { method: "PATCH", json: { enabled } })));
    toast(`${enabled ? "Enabled" : "Disabled"} ${ids.length} provider${ids.length > 1 ? "s" : ""}`);
  };
  const visibleIds = grouped.flatMap((g) => g.items.map((p) => p.id));
  const allSel = visibleIds.length > 0 && visibleIds.every((i) => sel.has(i));
  const current = providers.find((p) => p.id === active);

  return (
    <div className="flex h-full min-h-0">
      <div className={cx("relative flex-none transition-[width] duration-200", listOpen ? "w-full md:w-[340px]" : "w-0 md:w-0", mobileDetail && "hidden md:block")}>
        <div className={cx("flex h-full flex-col overflow-hidden bg-bg2", !listOpen && "invisible")}>
          <div className="space-y-3 p-4 pb-2">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">Providers <span className="ml-1 text-faint">{providers.length}</span></h2>
              <button className="btn btn-primary btn-sm" onClick={() => { setCreating(true); setMobileDetail(true); }}><Plus size={14} /> Custom</button>
            </div>
            <SearchBox value={q} onChange={setQ} placeholder="Search providers…" />
            <div className="flex items-center gap-2 rounded-xl bg-panel2 px-3 py-2">
              <Checkbox checked={allSel} indeterminate={sel.size > 0} onChange={(v) => setSel(v ? new Set(visibleIds) : new Set())} />
              <span className="text-[12px] font-medium text-muted">{sel.size ? `${sel.size} selected` : "Select all"}</span>
              {sel.size > 0 && (
                <div className="ml-auto flex gap-1.5">
                  <button className="btn btn-sm btn-primary" onClick={() => setEnabled([...sel], true)}><Power size={12} /> On</button>
                  <button className="btn btn-sm" onClick={() => setEnabled([...sel], false)}><PowerOff size={12} /> Off</button>
                </div>
              )}
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-6">
            {!loaded && Array.from({ length: 6 }).map((_, i) => <div key={i} className="skeleton h-14" />)}
            {grouped.map(({ c, items }) => (
              <div key={c}>
                <div className="px-2 pb-1.5 text-[10.5px] font-bold uppercase tracking-wider text-faint">{CATEGORY_LABEL[c]}</div>
                <div className="space-y-1">
                  {items.map((p) => {
                    const ct = counts.get(p.id) ?? { on: 0, all: 0 };
                    const st = providerState(p, ct.on);
                    return (
                      <div key={p.id} onClick={() => { setActive(p.id); setCreating(false); setMobileDetail(true); }} className={cx("group flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2.5 transition", active === p.id && !creating ? "bg-accent/12 ring-1 ring-accent/30" : "hover:bg-panel2")}>
                        <Checkbox checked={sel.has(p.id)} onChange={(v) => setSel((s) => { const n = new Set(s); if (v) n.add(p.id); else n.delete(p.id); return n; })} />
                        <div className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-panel3 text-[13px] font-bold text-accent2">{p.name[0]}</div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold">{p.name}</div>
                          <div className="flex items-center gap-1.5 text-[11px] text-faint"><span className={cx("dot", st.dot)} style={{ width: 6, height: 6 }} />{st.label} · {ct.on}/{ct.all} models</div>
                        </div>
                        <Toggle small on={p.enabled} onChange={(v) => setEnabled([p.id], v)} label="Enable provider" />
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="relative hidden w-0 md:block"><PanelToggle side="left" open={listOpen} onClick={() => setListOpen(!listOpen)} label="provider list" className="absolute -left-[13px] top-5 z-20" /></div>
      <div className={cx("min-w-0 flex-1 overflow-y-auto", !mobileDetail && listOpen && "hidden md:block")}>
        <div className="mx-auto max-w-4xl p-4 md:p-7">
          <button className="btn btn-ghost btn-sm mb-3 md:hidden" onClick={() => setMobileDetail(false)}><Chevron dir="left" size={14} strokeWidth={2.8} /> Providers</button>
          {creating ? (
            <Editor key="new" initial={BLANK as P} isNew onSaved={(id) => { setCreating(false); setActive(id); reload(); }} onCancel={() => setCreating(false)} />
          ) : current ? (
            <Editor key={current.id} initial={current} onSaved={() => reload()} onDeleted={() => { setActive(""); setMobileDetail(false); reload(); }} />
          ) : (
            <Empty icon={<Server size={20} />} title="Select a provider" hint="Choose a provider on the left to configure it." />
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return <div className={className}><label className="label">{label}</label>{children}{hint && <div className="hint">{hint}</div>}</div>;
}

function JsonField({ value, onChange }: { value: unknown; onChange: (v: Record<string, unknown>) => void }) {
  const [txt, setTxt] = useState(JSON.stringify(value ?? {}, null, 2));
  const [err, setErr] = useState("");
  return (
    <>
      <textarea className="input font-mono !text-[12px]" rows={4} value={txt} onChange={(e) => { setTxt(e.target.value); try { onChange(JSON.parse(e.target.value || "{}")); setErr(""); } catch { setErr("Invalid JSON"); } }} />
      {err && <div className="mt-1 text-[11px] text-danger">{err}</div>}
    </>
  );
}

function Editor({ initial, isNew, onSaved, onDeleted, onCancel }: { initial: P; isNew?: boolean; onSaved: (id: string) => void; onDeleted?: () => void; onCancel?: () => void }) {
  const { models, reload } = useApp();
  const toast = useToast();
  const [d, setD] = useState<P>(initial);
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<"" | "save" | "fetch" | "test" | "auto-endpoints">("");
  const [adv, setAdv] = useState(isNew ?? false);
  const [testRes, setTestRes] = useState<{ ok: boolean; msg: string } | null>(null);
  const set = <K extends keyof P>(k: K, v: P[K]) => setD((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const rows = models.filter((m) => m.providerId === initial.id);
  const ct = rows.filter((m) => m.enabled).length;
  const st = providerState(d, ct);

  const save = async () => {
    if (!d.name?.trim() || !d.baseUrl?.trim()) return toast("Name and Base URL are required", "err");
    setBusy("save");
    try {
      if (isNew) {
        const r = await api<P>("/api/providers", { json: d });
        toast("Provider created");
        onSaved(r.id);
      } else {
        await api(`/api/providers/${d.id}`, { method: "PATCH", json: d });
        toast("Saved");
        onSaved(d.id);
      }
    } catch (e) { toast((e as Error).message, "err"); }
    setBusy("");
  };
  const act = async (action: "fetch" | "test" | "auto-endpoints") => {
    if (dirty && !isNew) await api(`/api/providers/${d.id}`, { method: "PATCH", json: d });
    setBusy(action);
    setTestRes(null);
    try {
      const r = await api<{ ok: boolean; error?: string; message?: string; total?: number; added?: number; ms?: number }>(`/api/providers/${d.id}`, { json: { action } });
      if (action === "fetch") {
        toast(r.ok ? `Fetched ${r.total} models (${r.added} new)` : "Fetch failed – see Logs", r.ok ? "ok" : "err");
        setTestRes({ ok: !!r.ok, msg: r.ok ? `Fetched ${r.total} models · ${r.added} new` : r.error ?? "failed" });
        await reload();
      } else if (action === "auto-endpoints") {
        toast(r.ok ? (r.message ?? "Endpoints configured") : "Nothing to configure", r.ok ? "ok" : "info");
        setTestRes({ ok: !!r.ok, msg: r.message ?? "Endpoints are already configured" });
        if (r.ok) await reload();
      } else setTestRes({ ok: !!r.ok, msg: r.ok ? `${r.message} (${r.ms}ms)` : r.error ?? "failed" });
    } catch { /* logged */ }
    setBusy("");
  };
  const del = async () => {
    if (!confirm(`Delete provider “${d.name}” and its models?`)) return;
    await api(`/api/providers/${d.id}`, { method: "DELETE" });
    onDeleted?.();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={isNew ? "New custom provider" : d.name}
        subtitle={isNew ? "Any OpenAI-compatible endpoint – or media APIs via adapters." : d.description}
        icon={<Server size={20} />}
        actions={
          <>
            {!isNew && <span className={cx("badge", st.cls)}>{st.label}</span>}
            {!isNew && <Toggle on={d.enabled} onChange={(v) => { set("enabled", v); api(`/api/providers/${d.id}`, { method: "PATCH", json: { enabled: v } }).then(() => reload()); }} label="Enable provider" />}
          </>
        }
      />
      {d.notes && !isNew && <div className="flex gap-2 rounded-xl bg-info/10 p-3 text-[12.5px] text-info"><Info size={15} className="mt-0.5 flex-none" />{d.notes}</div>}

      <section className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[14px] font-semibold">Connection</h3>
          <div className="flex flex-wrap gap-2">
            {d.keyUrl && <a className="btn btn-sm" href={d.keyUrl} target="_blank" rel="noreferrer"><KeyRound size={13} /> Get API key <ExternalLink size={11} /></a>}
            {d.website && <a className="btn btn-sm btn-ghost" href={d.website} target="_blank" rel="noreferrer">Website <ExternalLink size={11} /></a>}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Provider name"><input className="input" value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="My provider" /></Field>
          <Field label="Priority (lower = earlier in auto chain)"><input className="input" inputMode="numeric" value={d.priority} onChange={(e) => set("priority", Number(e.target.value.replace(/\D/g, "")) || 0)} /></Field>
          <Field label="Base URL" className="md:col-span-2" hint={d.baseUrl.includes("{") ? "⚠ Replace the {PLACEHOLDER} with your real value." : "Example: https://api.example.com/v1"}>
            <input className="input font-mono" value={d.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} placeholder="https://api.example.com/v1" />
          </Field>
          <Field label={d.requiresKey ? "API key" : "API key (optional)"} className="md:col-span-2" hint={d.authType === "none" ? "Auth type is 'none' – the key is not sent." : "Stored on the server and only used by the router."}>
            <div className="flex gap-2">
              <input className="input font-mono" type={showKey ? "text" : "password"} autoComplete="off" value={d.apiKey} onChange={(e) => set("apiKey", e.target.value)} placeholder={d.requiresKey ? "sk-…" : "not required"} />
              <button className="btn btn-icon" onClick={() => setShowKey(!showKey)} title={showKey ? "Hide" : "Show"}>{showKey ? <EyeOff size={15} /> : <Eye size={15} />}</button>
            </div>
          </Field>
          <label className="flex items-center justify-between rounded-xl bg-panel2 px-4 py-3 text-[13px]"><span><b>Requires API key</b><span className="hint block">Providers without a key are skipped by the router.</span></span><Toggle on={d.requiresKey} onChange={(v) => set("requiresKey", v)} /></label>
          <label className="flex items-center justify-between rounded-xl bg-panel2 px-4 py-3 text-[13px]"><span className="flex items-center gap-2"><Zap size={14} className="text-warn" /><span><b>Single attempt</b><span className="hint block">One try only – no retries or fallback.</span></span></span><Toggle on={d.singleAttempt} onChange={(v) => set("singleAttempt", v)} /></label>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!isNew && <button className="btn" onClick={() => act("test")} disabled={!!busy}>{busy === "test" ? <Spinner /> : <PlugZap size={14} />} Test connection</button>}
          {!isNew && <button className="btn" onClick={() => act("fetch")} disabled={!!busy || !d.modelsPath}>{busy === "fetch" ? <Spinner /> : <RefreshCw size={14} />} Auto-fetch models</button>}
          {!isNew && <button className="btn" onClick={() => act("auto-endpoints")} disabled={!!busy} title="Fill in the chat, model, image and video paths that match this provider's adapter">{busy === "auto-endpoints" ? <Spinner /> : <Wand2 size={14} />} Auto-configure endpoints</button>}
          <button className="btn btn-primary" onClick={save} disabled={!!busy || (!dirty && !isNew)}>{busy === "save" ? <Spinner /> : <Save size={14} />} {isNew ? "Create provider" : "Save changes"}</button>
          {isNew && <button className="btn" onClick={onCancel}>Cancel</button>}
          {!isNew && !initial.builtin && <button className="btn btn-danger ml-auto" onClick={del}><Trash2 size={14} /> Delete</button>}
        </div>
        {testRes && <div className={cx("rounded-xl p-3 text-[12.5px]", testRes.ok ? "bg-accent/10 text-accent2" : "bg-danger/10 text-red-300")}>{testRes.msg}</div>}
      </section>

      <section className="card p-5">
        <button className="flex w-full items-center justify-between text-left" onClick={() => setAdv(!adv)}>
          <h3 className="text-[14px] font-semibold">Advanced configuration</h3>
          <Disclosure open={adv} size={16} className="text-faint" />
        </button>
        {adv && (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <Field label="Auth type"><select className="input" value={d.authType} onChange={(e) => set("authType", e.target.value)}><option value="bearer">Bearer token (Authorization)</option><option value="header">Custom header</option><option value="query">Query parameter</option><option value="none">None</option></select></Field>
            <Field label={d.authType === "query" ? "Query parameter name" : "Header name"}><input className="input" value={d.authHeader} onChange={(e) => set("authHeader", e.target.value)} disabled={d.authType === "none" || d.authType === "bearer"} /></Field>
            <Field label="Header value prefix"><input className="input font-mono" value={d.authPrefix} onChange={(e) => set("authPrefix", e.target.value)} disabled={d.authType !== "header"} /></Field>
            <Field label="Timeout (seconds, until first response)"><input className="input" inputMode="numeric" value={d.timeoutSec} onChange={(e) => set("timeoutSec", Number(e.target.value.replace(/\D/g, "")) || 0)} /></Field>
            <Field label="Chat path"><input className="input font-mono" value={d.chatPath} onChange={(e) => set("chatPath", e.target.value)} /></Field>
            <Field label="Models path" hint="Empty = no auto-fetch (add models manually)."><input className="input font-mono" value={d.modelsPath} onChange={(e) => set("modelsPath", e.target.value)} /></Field>
            <Field label="Retries on failure (0–3)"><input className="input" inputMode="numeric" value={d.retries} onChange={(e) => set("retries", Math.min(3, Number(e.target.value.replace(/\D/g, "")) || 0))} /></Field>
            <Field label="Notes"><input className="input" value={d.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
            <Field label="Extra headers (JSON)" className="md:col-span-2"><JsonField value={d.headers} onChange={(v) => set("headers", v as Record<string, string>)} /></Field>
            <Field label="Default request parameters (JSON merged into every chat request)" className="md:col-span-2" hint='e.g. {"temperature":0.7,"max_tokens":8192}'><JsonField value={d.params} onChange={(v) => set("params", v)} /></Field>
            <div className="md:col-span-2 mt-1 text-[12px] font-bold uppercase tracking-wider text-faint">Media (image / video)</div>
            <Field label="Image adapter"><select className="input" value={d.imageAdapter} onChange={(e) => set("imageAdapter", e.target.value)}><option value="none">None</option><option value="openai">OpenAI-compatible /images/generations</option><option value="pollinations">Pollinations (GET)</option><option value="fal">fal.ai queue</option><option value="replicate">Replicate predictions</option><option value="generic">Generic (templates)</option></select></Field>
            <Field label="Image path"><input className="input font-mono" value={d.imagePath} onChange={(e) => set("imagePath", e.target.value)} /></Field>
            <Field label="Video adapter"><select className="input" value={d.videoAdapter} onChange={(e) => set("videoAdapter", e.target.value)}><option value="none">None</option><option value="openai">OpenAI Sora /videos</option><option value="pollinations">Pollinations (GET)</option><option value="fal">fal.ai queue</option><option value="replicate">Replicate predictions</option><option value="generic">Generic (templates)</option></select></Field>
            <Field label="Video path"><input className="input font-mono" value={d.videoPath} onChange={(e) => set("videoPath", e.target.value)} /></Field>
            {(d.imageAdapter === "generic" || d.videoAdapter === "generic") && (
              <Field label="Generic adapter config (JSON)" className="md:col-span-2" hint='Keys: submitPath, method, bodyTemplate (use {{prompt}} {{model}} {{aspect}} {{duration}} {{image}} {{seed}}), resultPath, idPath, statusPath (use {{id}}), statusField, doneValues, failValues, pollSec, contentPath'>
                <JsonField value={d.adapterConfig} onChange={(v) => set("adapterConfig", v as Record<string, string>)} />
              </Field>
            )}
          </div>
        )}
      </section>

      {!isNew && (
        <section className="card p-5">
          <div className="mb-3 flex items-center justify-between"><h3 className="text-[14px] font-semibold">Models <span className="text-faint">{ct}/{rows.length} enabled</span></h3></div>
          <ModelTable rows={rows} providerId={d.id} />
        </section>
      )}
    </div>
  );
}
