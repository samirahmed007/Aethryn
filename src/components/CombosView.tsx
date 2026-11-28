"use client";
import { useMemo, useState } from "react";
import { Workflow, Plus, ArrowUp, ArrowDown, X, Pencil, Trash2, GripVertical, Sparkles, Zap } from "lucide-react";
import { Chevron } from "./icons";
import { useApp } from "./AppData";
import { Checkbox, CopyBtn, Empty, Modal, PageHeader, SearchBox, Toggle, cx, useToast } from "./ui";
import { api } from "@/lib/client";
import { modelLabel } from "./ModelPicker";
import { mkey, type C } from "@/lib/types";
import type { ComboMember } from "@/db/schema";

export function ChainEditor({ members, onChange, kind }: { members: ComboMember[]; onChange: (m: ComboMember[]) => void; kind: "chat" | "image" | "video" }) {
  const { models, providers, readyModels } = useApp();
  const [adding, setAdding] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const info = (m: ComboMember) => {
    const row = models.find((x) => x.providerId === m.providerId && x.modelId === m.modelId);
    const p = providers.find((x) => x.id === m.providerId);
    const ok = !!row && row.enabled && !!p?.enabled && (!p.requiresKey || !!p.apiKey);
    return { row, p, ok };
  };
  const move = (i: number, j: number) => {
    if (j < 0 || j >= members.length) return;
    const n = [...members];
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  return (
    <div>
      <div className="space-y-1.5">
        {members.map((m, i) => {
          const { row, p, ok } = info(m);
          return (
            <div key={`${m.providerId}::${m.modelId}`} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null && drag !== i) { const n = [...members]; const [x] = n.splice(drag, 1); n.splice(i, 0, x); onChange(n); } setDrag(null); }}
              className={cx("flex items-center gap-2 rounded-xl bg-panel2 px-2.5 py-2", drag === i && "opacity-40", m.enabled === false && "opacity-55")}>
              <GripVertical size={15} className="cursor-grab text-faint" />
              <span className="grid h-6 w-6 flex-none place-items-center rounded-full bg-accent/15 text-[11px] font-bold text-accent2">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold">{row ? modelLabel(row) : m.modelId}</div>
                <div className="truncate text-[11px] text-faint">{p?.name ?? m.providerId} · {m.modelId}{!ok && <span className="ml-1.5 text-warn">⚠ not ready (disabled / no key)</span>}</div>
              </div>
              <button className="btn btn-ghost btn-icon btn-sm" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp size={14} /></button>
              <button className="btn btn-ghost btn-icon btn-sm" disabled={i === members.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14} /></button>
              <Toggle small on={m.enabled !== false} onChange={(v) => onChange(members.map((x, k) => (k === i ? { ...x, enabled: v } : x)))} label="Enable member" />
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => onChange(members.filter((_, k) => k !== i))}><X size={14} /></button>
            </div>
          );
        })}
        {!members.length && <div className="rounded-xl border border-dashed border-line2 p-5 text-center text-[12.5px] text-muted">No models yet. Add models in the order they should be tried.</div>}
      </div>
      <button className="btn mt-3" onClick={() => setAdding(true)}><Plus size={14} /> Add models</button>
      {adding && (
        <AddMembers kind={kind} ready={readyModels(kind)} exist={new Set(members.map((m) => `${m.providerId}::${m.modelId}`))} onClose={() => setAdding(false)}
          onAdd={(list) => { onChange([...members, ...list]); setAdding(false); }} />
      )}
    </div>
  );
}

function AddMembers({ ready, exist, onAdd, onClose, kind }: { ready: ReturnType<ReturnType<typeof useApp>["readyModels"]>; exist: Set<string>; onAdd: (m: ComboMember[]) => void; onClose: () => void; kind: string }) {
  const { providers } = useApp();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const pn = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  const list = useMemo(() => ready.filter((m) => !exist.has(mkey(m)) && (!q || `${m.modelId} ${m.name} ${pn(m.providerId)}`.toLowerCase().includes(q.toLowerCase()))), [ready, exist, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(() => { const g = new Map<string, typeof list>(); list.forEach((m) => g.set(m.providerId, [...(g.get(m.providerId) ?? []), m])); return [...g.entries()]; }, [list]);
  const toggle = (k: string) => setSel((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  return (
    <Modal open onClose={onClose} wide title={`Add ${kind} models (${sel.length} selected)`} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!sel.length} onClick={() => onAdd(sel.map((k) => { const [providerId, ...r] = k.split("::"); return { providerId, modelId: r.join("::"), enabled: true }; }))}>Add {sel.length || ""} to chain</button></>}>
      <div className="mb-3 flex items-center gap-3">
        <SearchBox value={q} onChange={setQ} className="flex-1" placeholder="Search models…" />
        <label className="flex items-center gap-2 whitespace-nowrap text-[12.5px]"><Checkbox checked={list.length > 0 && list.every((m) => sel.includes(mkey(m)))} onChange={(v) => setSel(v ? [...new Set([...sel, ...list.map(mkey)])] : sel.filter((k) => !list.some((m) => mkey(m) === k)))} /> All ({list.length})</label>
      </div>
      {!groups.length && <Empty title="No models available" hint="Only enabled models of ready providers (enabled + key set) can be added." />}
      {groups.map(([pid, ms]) => (
        <div key={pid} className="mb-3">
          <div className="mb-1 px-1 text-[11px] font-bold uppercase tracking-wider text-faint">{pn(pid)} · {ms.length}</div>
          {ms.map((m) => (
            <label key={m.id} className="row-hover flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5">
              <Checkbox checked={sel.includes(mkey(m))} onChange={() => toggle(mkey(m))} />
              <span className="min-w-0 flex-1 truncate text-[13px]">{modelLabel(m)}</span><span className="truncate font-mono text-[11px] text-faint">{m.modelId !== modelLabel(m) ? m.modelId : ""}</span>
            </label>
          ))}
        </div>
      ))}
    </Modal>
  );
}

export function CombosView() {
  const { combos, settings, saveSettings, setCombos, reload } = useApp();
  const toast = useToast();
  const [editing, setEditing] = useState<Partial<C> | null>(null);
  const chain = settings?.autoChain ?? [];
  const patchCombo = async (id: number, p: Partial<C>) => {
    setCombos((cs) => cs.map((c) => (c.id === id ? { ...c, ...p } : c)));
    await api(`/api/combos/${id}`, { method: "PATCH", json: p }).catch(() => reload());
  };
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-7">
        <PageHeader icon={<Workflow size={20} />} title="Combos & Chains" subtitle="Build custom model names that route through providers in your order – use them anywhere (Claude Code, Cline, VS Code…)." actions={<button className="btn btn-primary" onClick={() => setEditing({ name: "", description: "", kind: "chat", members: [], strategy: "fallback", singleAttempt: false, enabled: true })}><Plus size={14} /> New combo model</button>} />

        <section className="card space-y-3 p-5">
          <div className="flex items-start gap-3">
            <div className="grid h-10 w-10 flex-none place-items-center rounded-xl bg-accent/15 text-accent2"><Sparkles size={18} /></div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-semibold">Global auto fallback chain</h3>
              <p className="text-[12.5px] text-muted">Used by the model name <code className="rounded bg-panel3 px-1.5 py-0.5 font-mono text-accent2">auto</code> and as the safety-net when a directly chosen model fails. Empty = every enabled, ready model ordered by provider priority.</p>
            </div>
            <CopyBtn text="auto" label="auto" />
          </div>
          <ChainEditor kind="chat" members={chain} onChange={(m) => saveSettings({ autoChain: m })} />
          <div className="flex flex-wrap gap-4 pt-2">
            <label className="flex items-center gap-2.5 text-[12.5px]"><Toggle small on={settings?.directFallback ?? true} onChange={(v) => saveSettings({ directFallback: v })} /> Fall back to the chain when a chosen model fails</label>
            <label className="flex items-center gap-2.5 text-[12.5px]"><Toggle small on={settings?.unknownModelFallback ?? true} onChange={(v) => saveSettings({ unknownModelFallback: v })} /> Route unknown model names (e.g. claude-sonnet-4-5) to default</label>
          </div>
        </section>

        <div className="space-y-3">
          {combos.map((c) => (
            <section key={c.id} className={cx("card p-5 transition", !c.enabled && "opacity-60")}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 text-[11px] font-bold uppercase tracking-wider text-faint">Model ID · {c.kind}</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="select-all break-all rounded-xl bg-accent/12 px-3 py-1.5 font-mono text-[15px] font-semibold text-accent2">{c.name}</code>
                    <CopyBtn text={c.name} label="Copy ID" small={false} />
                  </div>
                  {c.description && <p className="mt-2 text-[12.5px] text-muted">{c.description}</p>}
                </div>
                <div className="flex items-center gap-1.5">
                  {c.singleAttempt && <span className="badge badge-amber"><Zap size={10} /> single attempt</span>}
                  <span className="badge">{c.strategy}</span>
                  <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setEditing(c)}><Pencil size={14} /></button>
                  <button className="btn btn-ghost btn-icon btn-sm" onClick={async () => { if (confirm(`Delete combo “${c.name}”?`)) { await api(`/api/combos/${c.id}`, { method: "DELETE" }); reload(); } }}><Trash2 size={14} /></button>
                  <Toggle on={c.enabled} onChange={(v) => patchCombo(c.id, { enabled: v })} label="Enable combo" />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {c.members.map((m, i) => (
                  <span key={i} className="flex items-center gap-1.5">
                    {i > 0 && <Chevron dir="right" size={13} strokeWidth={2.4} className="text-faint" />}
                    <span className={cx("badge !px-2.5 !py-1 !text-[11.5px]", m.enabled === false && "line-through opacity-50")}>{i + 1}. {m.modelId}</span>
                  </span>
                ))}
                {!c.members.length && <span className="text-[12px] text-faint">No members</span>}
              </div>
            </section>
          ))}
          {!combos.length && <div className="card"><Empty icon={<Workflow size={20} />} title="No combo models yet" hint='Create e.g. "claude-opus-5-5" that tries Gemini, then Groq, then OpenRouter – then select it in Claude Code.' /></div>}
        </div>
      </div>
      {editing && <ComboModal initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); toast("Combo saved"); }} />}
    </div>
  );
}

function ComboModal({ initial, onClose, onSaved }: { initial: Partial<C>; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState({ name: initial.name ?? "", description: initial.description ?? "", kind: (initial.kind ?? "chat") as "chat" | "image" | "video", members: initial.members ?? [], strategy: initial.strategy ?? "fallback", singleAttempt: initial.singleAttempt ?? false, enabled: initial.enabled ?? true });
  const [err, setErr] = useState("");
  const save = async () => {
    setErr("");
    try {
      if (initial.id) await api(`/api/combos/${initial.id}`, { method: "PATCH", json: d });
      else await api("/api/combos", { json: d });
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal open onClose={onClose} wide title={initial.id ? "Edit combo model" : "New combo model"} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={!d.name || !d.members.length}>Save combo</button></>}>
      <div className="space-y-4">
        <div>
          <label className="label">Model ID (what other apps will call it)</label>
          <input className="input font-mono !text-[14px]" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value.replace(/\s+/g, "-") })} placeholder="claude-opus-5-5" autoFocus />
          <div className="hint">Letters, digits, <code>. _ - :</code> only. Tip: reuse a name like <code>claude-sonnet-4-5</code> to transparently replace it in Claude Code.</div>
        </div>
        <div><label className="label">Description</label><input className="input" value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div><label className="label">Type</label><select className="input" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as typeof d.kind, members: [] })}><option value="chat">Chat</option><option value="image">Image</option><option value="video">Video</option></select></div>
          <div><label className="label">Strategy</label><select className="input" value={d.strategy} onChange={(e) => setD({ ...d, strategy: e.target.value })}><option value="fallback">Ordered fallback</option><option value="round-robin">Round-robin</option><option value="random">Random</option><option value="fastest">Fastest (measured latency)</option><option value="cheapest">Cheapest (live pricing)</option><option value="healthiest">Healthiest (success rate)</option></select></div>
          <label className="flex items-end justify-between gap-2 rounded-xl bg-panel2 px-3 py-2.5 text-[12.5px]"><span><b>Single attempt</b><span className="hint block !mt-0">Only the first ready model</span></span><Toggle small on={d.singleAttempt} onChange={(v) => setD({ ...d, singleAttempt: v })} /></label>
        </div>
        <div><label className="label">Model chain (tried top → bottom, drag to reorder)</label><ChainEditor kind={d.kind} members={d.members} onChange={(members) => setD({ ...d, members })} /></div>
        {err && <div className="rounded-xl bg-danger/10 p-3 text-[12.5px] text-red-300">{err}</div>}
      </div>
    </Modal>
  );
}
