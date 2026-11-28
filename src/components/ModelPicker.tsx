"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Check, Sparkles, Workflow, Star, Eye, Wrench, Brain, X } from "lucide-react";
import { useApp } from "./AppData";
import { SearchBox, cx } from "./ui";
import { CATEGORY_LABEL } from "@/lib/catalog";
import { mkey, type M } from "@/lib/types";

export const modelLabel = (m: M) => m.name || m.modelId;

export function useModelLabel() {
  const { models, combos, providers } = useApp();
  return (v: string) => {
    if (!v || v === "auto") return "Auto (fallback chain)";
    const c = combos.find((x) => x.name === v);
    if (c) return c.name;
    const m = models.find((x) => mkey(x) === v);
    if (m) return `${modelLabel(m)}`;
    void providers;
    return v;
  };
}

export function CapIcons({ m }: { m: M }) {
  return (
    <span className="flex items-center gap-1 text-faint">
      {m.caps?.vision && <span title="Vision"><Eye size={12} /></span>}
      {m.caps?.tools && <span title="Tools"><Wrench size={12} /></span>}
      {m.caps?.reasoning && <span title="Reasoning"><Brain size={12} /></span>}
    </span>
  );
}

export function ModelPicker({ value, onChange, type = "chat", includeAuto = true, includeCombos = true, className, align = "left", placeholder }: { value: string; onChange: (v: string) => void; type?: "chat" | "image" | "video"; includeAuto?: boolean; includeCombos?: boolean; className?: string; align?: "left" | "right"; placeholder?: string }) {
  const { models, providers, combos, settings, readyModels } = useApp();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const wrap = useRef<HTMLDivElement>(null);
  const label = useModelLabel();

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open]);

  const groups = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const ready = readyModels(type);
    const by = new Map<string, M[]>();
    for (const m of ready) {
      if (ql && !(`${m.modelId} ${m.name}`.toLowerCase().includes(ql) || providers.find((p) => p.id === m.providerId)?.name.toLowerCase().includes(ql))) continue;
      by.set(m.providerId, [...(by.get(m.providerId) ?? []), m]);
    }
    return [...by.entries()].map(([pid, ms]) => ({ p: providers.find((p) => p.id === pid)!, ms })).filter((g) => g.p).sort((a, b) => a.p.priority - b.p.priority);
  }, [q, readyModels, providers, type]);

  const combosShown = includeCombos ? combos.filter((c) => c.enabled && c.kind === type && (!q || c.name.toLowerCase().includes(q.toLowerCase()))) : [];
  const defKey = type === "chat" ? settings?.defaultModel : type === "image" ? settings?.defaultImageModel : settings?.defaultVideoModel;
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setQ("");
  };
  const toggle = (id: string) => setClosed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const searching = !!q.trim();
  const autoMatch = includeAuto && (!q || "auto fallback chain".includes(q.toLowerCase()));

  return (
    <div ref={wrap} className={cx("relative", className)}>
      <button type="button" onClick={() => setOpen(!open)} className="btn max-w-full gap-2 !px-3">
        {value === "auto" || !value ? <Sparkles size={14} className="text-accent2" /> : combos.some((c) => c.name === value) ? <Workflow size={14} className="text-accent2" /> : <span className="dot bg-accent" />}
        <span className="truncate">{value ? label(value) : placeholder ?? "Select model"}</span>
        <ChevronDown size={14} className={cx("flex-none text-faint transition", open && "rotate-180")} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-[89] bg-black/60 backdrop-blur-[2px] sm:bg-transparent sm:backdrop-blur-0" onMouseDown={() => setOpen(false)} />
          <div onMouseDown={(e) => e.stopPropagation()} className={cx("anim-pop menu fixed inset-x-0 bottom-0 z-[90] flex flex-col overflow-hidden rounded-b-none rounded-t-3xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-full sm:mt-2 sm:w-[380px] sm:rounded-2xl", "max-h-[78dvh] sm:max-h-[min(520px,70dvh)]", align === "right" ? "sm:right-0" : "sm:left-0")} style={{ background: "var(--solid)" }}>
            <div className="flex items-center gap-2 p-3">
              <SearchBox value={q} onChange={setQ} placeholder="Search models or providers…" className="flex-1" />
              <button className="btn btn-ghost btn-icon btn-sm sm:hidden" onClick={() => setOpen(false)}><X size={16} /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {(autoMatch || combosShown.length > 0) && (
                <div className="mb-1">
                  <div className="px-2 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-wider text-faint">Auto &amp; Combos</div>
                  {autoMatch && <Item active={value === "auto"} onClick={() => pick("auto")} icon={<Sparkles size={14} className="text-accent2" />} title="Auto – fallback chain" sub="Tries your enabled models in order" star={defKey === "auto"} />}
                  {combosShown.map((c) => <Item key={c.id} active={value === c.name} onClick={() => pick(c.name)} icon={<Workflow size={14} className="text-accent2" />} title={c.name} sub={`${c.members.length} models · ${c.strategy}`} star={defKey === c.name} />)}
                </div>
              )}
              {groups.map(({ p, ms }) => {
                const isOpen = searching || !closed.has(p.id);
                return (
                  <div key={p.id} className="mb-0.5">
                    <button onClick={() => toggle(p.id)} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-panel2">
                      {isOpen ? <ChevronDown size={14} className="text-faint" /> : <ChevronRight size={14} className="text-faint" />}
                      <span className="text-[12.5px] font-semibold">{p.name}</span>
                      <span className="badge">{ms.length}</span>
                      {p.category === "free-nokey" && <span className="badge badge-green">Free</span>}
                    </button>
                    {isOpen && ms.map((m) => <Item key={m.id} active={value === mkey(m)} onClick={() => pick(mkey(m))} title={modelLabel(m)} sub={m.modelId !== modelLabel(m) ? m.modelId : undefined} right={<CapIcons m={m} />} star={defKey === mkey(m)} free={m.free} />)}
                  </div>
                );
              })}
              {!groups.length && !combosShown.length && !autoMatch && (
                <div className="px-4 py-10 text-center text-[12.5px] text-muted">
                  No {type} models ready{q ? ` matching “${q}”` : ""}.<br />Enable a provider (and add its API key) in <b>Providers</b>.
                  <div className="mt-1 text-faint">{CATEGORY_LABEL["free-nokey"]} providers work without a key.</div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Item({ active, onClick, icon, title, sub, right, star, free }: { active: boolean; onClick: () => void; icon?: React.ReactNode; title: string; sub?: string; right?: React.ReactNode; star?: boolean; free?: boolean }) {
  return (
    <button onClick={onClick} className={cx("flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition", active ? "bg-accent/12" : "hover:bg-panel2")}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium">{title}</span>
          {free && <span className="badge badge-green !py-0">free</span>}
          {star && <Star size={11} className="flex-none fill-warn text-warn" />}
        </span>
        {sub && <span className="block truncate text-[11px] text-faint">{sub}</span>}
      </span>
      {right}
      {active && <Check size={15} className="flex-none text-accent2" />}
    </button>
  );
}
