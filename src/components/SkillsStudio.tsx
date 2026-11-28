"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Brain, Check, Copy, FileText, Pencil, Plus, Search as SearchIcon, Sparkles, Trash2, Bot, ShieldCheck, Globe, Map as MapIcon, Terminal, Zap } from "lucide-react";
import { CopyBtn, Empty, Modal, PageHeader, SearchBox, Tabs, Toggle, cx, useToast } from "./ui";
import { api, clientLog } from "@/lib/client";

type Skill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  builtin: boolean;
  enabled: boolean;
  source?: "builtin" | "db" | "workspace";
  file?: string;
  category?: string;
  allowedTools?: string[];
};

type AgentSpec = {
  id: string;
  name: string;
  description: string;
  icon: string;
  maxSteps: number;
  tools: string[];
};

type ToolSpec = { name: string; description: string; tier: string; category: string; parallel: boolean; label: string };

const AGENT_ICON: Record<string, typeof Bot> = {
  bot: Bot,
  globe: Globe,
  search: SearchIcon,
  map: MapIcon,
  shield: ShieldCheck,
  check: Check,
};

const TIER_CLS: Record<string, string> = {
  safe: "badge-green",
  workspace: "badge-blue",
  exec: "badge-amber",
  network: "badge-violet",
  destructive: "badge-red",
};

export function SkillsStudio() {
  const toast = useToast();
  const [tab, setTab] = useState<"skills" | "agents" | "tools">("skills");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [agents, setAgents] = useState<AgentSpec[]>([]);
  const [tools, setTools] = useState<ToolSpec[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<Skill> | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await api<Skill[]>("/api/skills");
      setSkills(s);
      const a = await api<{ agents: AgentSpec[]; tools: ToolSpec[] }>("/api/agents");
      setAgents(a.agents);
      setTools(a.tools);
    } catch (e) {
      clientLog("error", "skills", (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const toggle = async (s: Skill, enabled: boolean) => {
    setSkills((x) => x.map((v) => (v.id === s.id ? { ...v, enabled } : v)));
    try {
      await api("/api/skills", { method: "PATCH", json: { id: s.id, builtin: s.builtin, enabled } });
    } catch (e) {
      toast((e as Error).message, "err");
      load();
    }
  };

  const remove = async (s: Skill) => {
    if (!confirm(`Delete skill “${s.name}”?`)) return;
    try {
      await api(`/api/skills?id=${encodeURIComponent(s.id)}`, { method: "DELETE" });
      toast("Skill deleted");
      load();
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return skills
      .filter((s) => !ql || `${s.name} ${s.description} ${s.category ?? ""}`.toLowerCase().includes(ql))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }, [skills, q]);

  const byCategory = useMemo(() => {
    const g = new Map<string, Skill[]>();
    for (const s of filtered) {
      const k = s.category ?? (s.builtin ? "built-in" : "custom");
      g.set(k, [...(g.get(k) ?? []), s]);
    }
    return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-7">
        <PageHeader
          icon={<Brain size={20} />}
          title="Skills & Agents"
          subtitle="The agentic brain of Aethryn: reusable skills with progressive disclosure, specialised sub-agents and a permission-aware tool belt."
          actions={
            <button className="btn btn-primary" onClick={() => setEditing({ name: "", description: "", instructions: "" })}>
              <Plus size={14} /> New skill
            </button>
          }
        />

        <div className="flex flex-wrap items-center gap-3">
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { id: "skills", label: `Skills (${skills.length})` },
              { id: "agents", label: `Sub-agents (${agents.length})` },
              { id: "tools", label: `Tools (${tools.length})` },
            ]}
          />
          {tab === "skills" && <SearchBox value={q} onChange={setQ} placeholder="Search skills…" className="min-w-[220px] flex-1" />}
        </div>

        {tab === "skills" && (
          <>
            {loading && <div className="skeleton h-40" />}
            {!loading && !skills.length && (
              <div className="card">
                <Empty icon={<Brain size={20} />} title="No skills" hint="Create a skill to teach the agent a repeatable procedure." />
              </div>
            )}
            {byCategory.map(([cat, items]) => (
              <section key={cat} className="space-y-2">
                <div className="px-1 text-[11px] font-bold uppercase tracking-wider text-faint">{cat}</div>
                <div className="grid gap-3 md:grid-cols-2">
                  {items.map((s) => (
                    <div key={s.id} className={cx("card p-4 transition", !s.enabled && "opacity-55")}>
                      <div className="flex items-start gap-3">
                        <div className="grid h-9 w-9 flex-none place-items-center rounded-xl bg-accent/15 text-accent2">
                          <Sparkles size={16} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="truncate font-mono text-[13px] font-semibold text-accent2">{s.name}</code>
                            {s.source === "workspace" && <span className="badge badge-blue">workspace</span>}
                            {!s.builtin && <span className="badge">custom</span>}
                            {s.allowedTools?.length ? <span className="badge badge-violet">{s.allowedTools.length} tools</span> : null}
                          </div>
                          <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{s.description}</p>
                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            <Toggle small on={s.enabled} onChange={(v) => toggle(s, v)} label="Enable skill" />
                            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(s)}>
                              <Pencil size={12} /> Edit
                            </button>
                            <button className="btn btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(s.instructions); toast("Instructions copied"); }}>
                              <Copy size={12} /> Copy
                            </button>
                            {!s.builtin && (
                              <button className="btn btn-ghost btn-sm btn-danger" onClick={() => remove(s)}>
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            <div className="card p-5 text-[12.5px] text-muted">
              <div className="mb-1 flex items-center gap-2 text-[14px] font-semibold text-fg">
                <FileText size={15} className="text-accent2" /> Drop your own SKILL.md
              </div>
              Create <code className="font-mono text-accent2">workspace/skills/&lt;your-skill&gt;/SKILL.md</code> and Aethryn picks it up automatically:
              <pre className="mt-2 overflow-x-auto rounded-xl bg-panel2 p-3 font-mono text-[12px] text-fg">{`---
name: my-skill
description: When to use this skill.
allowed-tools: read_file, write_file
---

# My skill
1. Step one…
2. Step two…`}</pre>
            </div>
          </>
        )}

        {tab === "agents" && (
          <div className="grid gap-3 md:grid-cols-2">
            {agents.map((a) => {
              const Icon = AGENT_ICON[a.icon] ?? Bot;
              return (
                <div key={a.id} className="card p-5">
                  <div className="flex items-start gap-3">
                    <div className="grid h-10 w-10 flex-none place-items-center rounded-xl bg-accent/15 text-accent2">
                      <Icon size={18} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-semibold">{a.name}</div>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{a.description}</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <span className="badge">max {a.maxSteps} steps</span>
                        {a.tools.map((t) => (
                          <span key={t} className="badge badge-blue font-mono text-[10px]">{t}</span>
                        ))}
                      </div>
                    </div>
                    <CopyBtn text={`spawn_agent(task=…, agent="${a.id}")`} />
                  </div>
                </div>
              );
            })}
            <div className="card p-5 md:col-span-2">
              <div className="mb-1 flex items-center gap-2 text-[14px] font-semibold">
                <Zap size={15} className="text-warn" /> How delegation works
              </div>
              <ol className="ml-4 list-decimal space-y-1 text-[12.5px] text-muted">
                <li>The agent calls <code className="font-mono text-accent2">spawn_agent</code> with the specialist (<code className="font-mono">research</code>, <code className="font-mono">explore</code>, <code className="font-mono">plan</code>, <code className="font-mono">review</code>, <code className="font-mono">verify</code>) and a complete brief.</li>
                <li>The sub-agent runs its own tool loop with a restricted tool belt and its own step budget.</li>
                <li>Only its final written result returns to the parent — the main context stays small.</li>
                <li>Enable <b>Verify before final answer</b> in Settings to have a verifier challenge every completed task.</li>
              </ol>
            </div>
          </div>
        )}

        {tab === "tools" && (
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-[12.5px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
                    <th className="px-4 py-2.5 font-semibold">Tool</th>
                    <th className="px-4 py-2.5 font-semibold">Purpose</th>
                    <th className="px-4 py-2.5 font-semibold">Permission</th>
                    <th className="px-4 py-2.5 font-semibold">Parallel</th>
                  </tr>
                </thead>
                <tbody>
                  {tools.map((t) => (
                    <tr key={t.name} className="border-b border-line last:border-0">
                      <td className="px-4 py-2.5">
                        <code className="font-mono text-[12px] font-semibold text-accent2">{t.name}</code>
                      </td>
                      <td className="px-4 py-2.5 text-muted">{t.description}</td>
                      <td className="px-4 py-2.5">
                        <span className={cx("badge", TIER_CLS[t.tier] ?? "badge")}>{t.tier}</span>
                      </td>
                      <td className="px-4 py-2.5">{t.parallel ? <Check size={14} className="text-accent2" /> : <span className="text-faint">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {editing && <SkillModal initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); toast("Skill saved"); }} />}
    </div>
  );
}

function SkillModal({ initial, onClose, onSaved }: { initial: Partial<Skill>; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState({ name: initial.name ?? "", description: initial.description ?? "", instructions: initial.instructions ?? "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      if (initial.id) await api("/api/skills", { method: "PATCH", json: { id: initial.id, builtin: initial.builtin, ...d } });
      else await api("/api/skills", { method: "POST", json: d });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={initial.id ? `Edit skill · ${initial.name}` : "New skill"}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !d.name.trim() || !d.instructions.trim()}>
            {busy ? "Saving…" : "Save skill"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="label">Name (kebab-case)</label>
          <input className="input font-mono" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value.replace(/\s+/g, "-") })} placeholder="my-skill" autoFocus />
        </div>
        <div>
          <label className="label">Description — when should the agent use this?</label>
          <input className="input" value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="Create Word, Excel and PDF files programmatically." />
          <div className="hint">This is the only text always visible to the model — make it specific and trigger-oriented.</div>
        </div>
        <div>
          <label className="label">Instructions</label>
          <textarea className="input font-mono !text-[12px]" rows={14} value={d.instructions} onChange={(e) => setD({ ...d, instructions: e.target.value })} placeholder={"1. First step…\n2. Second step…"} />
          <div className="hint">Loaded on demand through the <code>load_skill</code> tool — keep it concise and imperative.</div>
        </div>
        {err && <div className="rounded-xl bg-danger/10 p-3 text-[12.5px] text-red-300">{err}</div>}
      </div>
    </Modal>
  );
}
