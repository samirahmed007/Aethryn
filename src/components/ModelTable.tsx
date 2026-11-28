"use client";
import { useMemo, useState } from "react";
import { Star, FlaskConical, Pencil, Trash2, CheckCircle2, XCircle, Zap, Eye, Wrench, Brain, Power, PowerOff, Plus } from "lucide-react";
import { useApp } from "./AppData";
import { Checkbox, Empty, Modal, SearchBox, Spinner, Toggle, cx, useToast } from "./ui";
import { api } from "@/lib/client";
import { mkey, type M } from "@/lib/types";
import { fmtNum } from "@/lib/client";

const TYPES = ["all", "chat", "image", "video", "audio", "embedding", "other"] as const;

export function ModelTable({ rows, showProvider, providerId, onlyType }: { rows: M[]; showProvider?: boolean; providerId?: string; onlyType?: string }) {
  const { providers, settings, saveSettings, setModels, reload } = useApp();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>((onlyType as (typeof TYPES)[number]) ?? "all");
  const [status, setStatus] = useState<"all" | "on" | "off">("all");
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [limit, setLimit] = useState(120);
  const [testing, setTesting] = useState<Set<number>>(new Set());
  const [report, setReport] = useState<M | null>(null);
  const [edit, setEdit] = useState<M | null>(null);
  const [adding, setAdding] = useState(false);
  const pname = useMemo(() => new Map(providers.map((p) => [p.id, p.name])), [providers]);

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return rows.filter((m) => (type === "all" || m.type === type) && (status === "all" || (status === "on") === m.enabled) && (!ql || `${m.modelId} ${m.name} ${pname.get(m.providerId) ?? ""}`.toLowerCase().includes(ql)));
  }, [rows, q, type, status, pname]);
  const shown = filtered.slice(0, limit);
  const allSel = filtered.length > 0 && filtered.every((m) => sel.has(m.id));
  const someSel = filtered.some((m) => sel.has(m.id));
  const selIds = [...sel].filter((id) => rows.some((r) => r.id === id));

  const patch = async (ids: number[], p: Partial<M>) => {
    setModels((ms) => ms.map((m) => (ids.includes(m.id) ? { ...m, ...p } : m)));
    try {
      await api("/api/models", { method: "PATCH", json: { ids, patch: p } });
    } catch {
      reload();
    }
  };
  const bulk = async (p: Partial<M>, msg: string) => {
    await patch(selIds, p);
    toast(`${msg}: ${selIds.length} model${selIds.length > 1 ? "s" : ""}`);
  };
  const setDefault = (m: M) => {
    const k = mkey(m);
    if (m.type === "image") saveSettings({ defaultImageModel: k });
    else if (m.type === "video") saveSettings({ defaultVideoModel: k });
    else saveSettings({ defaultModel: k });
    toast(`Default ${m.type} model: ${m.name || m.modelId}`);
  };
  const isDefault = (m: M) => { const k = mkey(m); return m.type === "image" ? settings?.defaultImageModel === k : m.type === "video" ? settings?.defaultVideoModel === k : settings?.defaultModel === k; };

  const test = async (ids: number[]) => {
    setTesting((t) => new Set([...t, ...ids]));
    try {
      const r = await api<{ results: Record<number, { test: M["test"]; caps: M["caps"] }> }>("/api/models/test", { json: { ids } });
      setModels((ms) => ms.map((m) => (r.results[m.id] ? { ...m, test: r.results[m.id].test, caps: r.results[m.id].caps } : m)));
      const bad = ids.filter((i) => r.results[i] && !r.results[i].test?.ok).length;
      toast(bad ? `${ids.length - bad} passed, ${bad} failed – see Logs` : `All ${ids.length} test(s) passed`, bad ? "err" : "ok");
    } catch { /* logged */ }
    setTesting((t) => { const n = new Set(t); ids.forEach((i) => n.delete(i)); return n; });
  };
  const del = async (ids: number[]) => {
    if (!confirm(`Delete ${ids.length} model(s) from the list?`)) return;
    await api(`/api/models?ids=${ids.join(",")}`, { method: "DELETE" });
    setSel(new Set());
    reload();
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder={`Search ${rows.length} models…`} className="min-w-[180px] flex-1" />
        {!onlyType && (
          <div className="no-scrollbar flex gap-0.5 overflow-x-auto rounded-xl bg-panel p-0.5 ring-1 ring-line">
            {TYPES.map((t) => <button key={t} onClick={() => setType(t)} className={cx("rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold capitalize", type === t ? "bg-accent/15 text-accent2" : "text-muted hover:text-fg")}>{t}</button>)}
          </div>
        )}
        <select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="all">All status</option><option value="on">Enabled</option><option value="off">Disabled</option>
        </select>
        {providerId && <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus size={13} /> Add model</button>}
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-panel2 px-3 py-2">
        <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium">
          <Checkbox checked={allSel} indeterminate={someSel} onChange={(v) => setSel(v ? new Set([...sel, ...filtered.map((m) => m.id)]) : new Set([...sel].filter((id) => !filtered.some((m) => m.id === id))))} />
          {sel.size ? `${selIds.length} selected` : `Select all (${filtered.length})`}
        </label>
        {selIds.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button className="btn btn-sm btn-primary" onClick={() => bulk({ enabled: true }, "Enabled")}><Power size={13} /> Enable</button>
            <button className="btn btn-sm" onClick={() => bulk({ enabled: false }, "Disabled")}><PowerOff size={13} /> Disable</button>
            <button className="btn btn-sm" onClick={() => bulk({ singleAttempt: true }, "Single-attempt on")}><Zap size={13} /> 1× on</button>
            <button className="btn btn-sm" onClick={() => bulk({ singleAttempt: false }, "Single-attempt off")}>1× off</button>
            <button className="btn btn-sm" onClick={() => test(selIds)}><FlaskConical size={13} /> Test</button>
            {providerId && <button className="btn btn-sm btn-danger" onClick={() => del(selIds)}><Trash2 size={13} /></button>}
          </div>
        )}
      </div>

      {!filtered.length ? (
        <Empty title="No models match" hint={rows.length ? "Try clearing the search or filters." : "Use “Fetch models” to load the provider's live list, or add one manually."} />
      ) : (
        <div className="space-y-1">
          {shown.map((m) => (
            <div key={m.id} className={cx("row-hover flex items-center gap-3 rounded-xl px-3 py-2 transition", sel.has(m.id) && "bg-accent/8", !m.enabled && "opacity-60")}>
              <Checkbox checked={sel.has(m.id)} onChange={(v) => setSel((s) => { const n = new Set(s); if (v) n.add(m.id); else n.delete(m.id); return n; })} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[13px] font-semibold">{m.name || m.modelId}</span>
                  <span className="badge">{m.type}</span>
                  {m.free && <span className="badge badge-green">free</span>}
                  {m.caps?.vision && <span className="badge badge-blue" title="Vision"><Eye size={10} /> vision</span>}
                  {m.caps?.tools && <span className="badge badge-violet" title="Tool calling"><Wrench size={10} /> tools</span>}
                  {m.caps?.reasoning && <span className="badge badge-amber" title="Reasoning"><Brain size={10} /> reasoning</span>}
                  {m.contextLength ? <span className="badge">{fmtNum(m.contextLength)} ctx</span> : null}
                </div>
                <div className="truncate font-mono text-[11px] text-faint">{showProvider && <span className="text-muted">{pname.get(m.providerId)} · </span>}{m.modelId}</div>
              </div>
              <button className="hidden items-center sm:flex" title="Capability report" onClick={() => setReport(m)}>
                {testing.has(m.id) ? <Spinner /> : m.test ? m.test.ok ? <CheckCircle2 size={16} className="text-accent2" /> : <XCircle size={16} className="text-danger" /> : <span className="text-[11px] text-faint">untested</span>}
              </button>
              <button className="btn btn-ghost btn-icon btn-sm hidden sm:inline-flex" title="Test capabilities" onClick={() => test([m.id])} disabled={testing.has(m.id)}><FlaskConical size={14} /></button>
              <button className={cx("btn btn-ghost btn-icon btn-sm", m.singleAttempt && "!text-warn")} title={m.singleAttempt ? "Single attempt ON – no retries / fallback after this model fails" : "Single attempt OFF"} onClick={() => patch([m.id], { singleAttempt: !m.singleAttempt })}><Zap size={14} className={m.singleAttempt ? "fill-warn" : ""} /></button>
              <button className="btn btn-ghost btn-icon btn-sm" title={isDefault(m) ? "Default model" : "Set as default"} onClick={() => setDefault(m)}><Star size={14} className={isDefault(m) ? "fill-warn text-warn" : ""} /></button>
              <button className="btn btn-ghost btn-icon btn-sm hidden sm:inline-flex" title="Edit" onClick={() => setEdit(m)}><Pencil size={14} /></button>
              <Toggle on={m.enabled} onChange={(v) => patch([m.id], { enabled: v })} small label="Enable model" />
            </div>
          ))}
          {filtered.length > limit && <button className="btn mx-auto mt-3 flex" onClick={() => setLimit(limit + 200)}>Show more ({filtered.length - limit} remaining)</button>}
        </div>
      )}

      <Modal open={!!report} onClose={() => setReport(null)} title={`Capability report · ${report?.name || report?.modelId}`}
        footer={report && <button className="btn btn-primary" onClick={() => { test([report.id]); setReport(null); }}><FlaskConical size={14} /> Re-run all tests</button>}>
        {report?.test ? (
          <div className="space-y-2">
            <div className="text-[12px] text-muted">Tested {new Date(report.test.at).toLocaleString()} · {report.test.latencyMs}ms total</div>
            {Object.entries(report.test.results).map(([k, v]) => (
              <div key={k} className="flex items-start gap-3 rounded-xl bg-panel2 p-3">
                {v.ok ? <CheckCircle2 size={16} className="mt-0.5 text-accent2" /> : <XCircle size={16} className="mt-0.5 text-danger" />}
                <div className="min-w-0 flex-1"><div className="text-[13px] font-semibold capitalize">{k}{v.ms ? <span className="ml-2 text-[11px] font-normal text-faint">{v.ms}ms</span> : null}</div><div className="break-words text-[12px] text-muted">{v.note || (v.ok ? "Passed" : "Failed")}</div></div>
              </div>
            ))}
          </div>
        ) : <Empty title="Not tested yet" hint="Runs chat, streaming, vision, tool-calling, reasoning and JSON-mode checks against the real model." />}
      </Modal>
      {edit && <EditModel m={edit} onClose={() => setEdit(null)} onSave={(p) => { patch([edit.id], p); setEdit(null); }} />}
      {adding && providerId && <AddModel providerId={providerId} onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
    </div>
  );
}

function EditModel({ m, onClose, onSave }: { m: M; onClose: () => void; onSave: (p: Partial<M>) => void }) {
  const [name, setName] = useState(m.name);
  const [type, setType] = useState(m.type);
  const [ctx, setCtx] = useState(String(m.contextLength ?? ""));
  const [caps, setCaps] = useState(m.caps ?? {});
  return (
    <Modal open onClose={onClose} title="Edit model" footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => onSave({ name, type, contextLength: ctx ? Number(ctx) : null, caps })}>Save</button></>}>
      <div className="space-y-3">
        <div><label className="label">Model ID</label><input className="input font-mono" value={m.modelId} readOnly /></div>
        <div><label className="label">Display name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={m.modelId} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label">Type</label><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{TYPES.filter((t) => t !== "all").map((t) => <option key={t}>{t}</option>)}</select></div>
          <div><label className="label">Context window (tokens)</label><input className="input" inputMode="numeric" value={ctx} onChange={(e) => setCtx(e.target.value.replace(/\D/g, ""))} placeholder="unknown" /></div>
        </div>
        <div>
          <label className="label">Capabilities (override)</label>
          <div className="grid grid-cols-2 gap-2">
            {(["vision", "tools", "reasoning", "json", "streaming"] as const).map((k) => (
              <label key={k} className="flex items-center justify-between rounded-xl bg-panel2 px-3 py-2 text-[12.5px] capitalize">{k}<Toggle small on={!!caps[k]} onChange={(v) => setCaps({ ...caps, [k]: v })} /></label>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function AddModel({ providerId, onClose, onDone }: { providerId: string; onClose: () => void; onDone: () => void }) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState("chat");
  const toast = useToast();
  return (
    <Modal open onClose={onClose} title="Add model manually" footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!id.trim()} onClick={async () => { try { await api("/api/models", { json: { providerId, modelId: id.trim(), name, type } }); onDone(); } catch (e) { toast((e as Error).message, "err"); } }}>Add</button></>}>
      <div className="space-y-3">
        <div><label className="label">Model ID</label><input className="input font-mono" value={id} onChange={(e) => setId(e.target.value)} placeholder="e.g. gpt-4o-mini" autoFocus /></div>
        <div><label className="label">Display name (optional)</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div><label className="label">Type</label><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{TYPES.filter((t) => t !== "all").map((t) => <option key={t}>{t}</option>)}</select></div>
      </div>
    </Modal>
  );
}
