"use client";
/* eslint-disable @next/next/no-img-element -- The images here are the user's own files: data
   URLs from a paste or a drop, and files served by the media API. next/image cannot
   optimise either of them, and it would only add a proxy in front of the app. */
import { memo, useEffect, useState } from "react";
import { Archive, Bot, Brain, Check, Copy, Download, FileText, Globe, ImageIcon, ListChecks, Pencil, RefreshCw, RotateCcw, Scissors, Search, SquareTerminal, Target, ThumbsDown, ThumbsUp, Trash2, Volume2, VolumeX, Wand2, X, CornerDownRight, Play, TriangleAlert, Sparkles, FilePen, FileDown, Save } from "lucide-react";
import { Disclosure, SelectChevron } from "./icons";
import { Markdown, extractCodeBlocks, zipBlocks } from "./Markdown";
import { Spinner, cx } from "./ui";
import { copyText, downloadBlob, fmtBytes } from "@/lib/client";

export type Attachment = { name: string; type: string; size: number; kind: "image" | "text" | "archive" | "file"; dataUrl?: string; text?: string; workspacePath?: string; note?: string };
export type ToolCall = { id: string; name: string; args: Record<string, unknown>; status: "running" | "ok" | "error"; output?: string; length?: number };
export type AgentRun = { agent: string; task: string; ok?: boolean };
export type Evaluation = { expression: string; passed: boolean; evidence?: string };
export type Msg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  think?: string;
  thinkMs?: number;
  tools?: ToolCall[];
  plan?: { text: string; status: string }[];
  sources?: { title: string; url: string }[];
  steps?: { id: string; label: string; detail?: string; status: string }[];
  files?: { path: string; name: string; size: number; description?: string }[];
  attachments?: Attachment[];
  model?: { provider: string; providerName: string; model: string; requested: string; via?: string };
  stats?: { ms: number; promptTokens: number; completionTokens: number; steps: number; continuations: number; cost?: number };
  notices?: string[];
  error?: { message: string; reasons: { provider: string; model: string; kind: string; status?: number; reason: string }[] };
  alts?: string[];
  feedback?: "up" | "down";
  finish?: string;
  streaming?: boolean;
  mode?: { thinking?: boolean; web?: boolean; agent?: boolean };
  /** Sub-agents delegated during this turn. */
  agentRuns?: AgentRun[];
  /** Explicit evaluations recorded by the agent. */
  evaluations?: Evaluation[];
  /** Result of the optional verification pass. */
  verification?: { output: string; ok: boolean };
  /** Structured todo list maintained by the agent. */
  todos?: { id: number; text: string; status: string; notes?: string }[];
  /** The objective of the task, pinned by the agent. */
  goal?: string;
  /** How the context window was condensed during this turn. */
  compaction?: { before: number; after: number; level: string };
};

export const mdToPlain = (s: string) =>
  s.replace(/```[^\n]*\n([\s\S]*?)```/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^#{1,6}\s+/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)").replace(/^\s*>\s?/gm, "").replace(/^\s*[-*+]\s+/gm, "• ");

const TOOL_ICON: Record<string, typeof FileText> = { read_file: FileText, write_file: FilePen, edit_file: FilePen, list_files: ListChecks, run_command: SquareTerminal, web_search: Search, fetch_url: Globe, create_archive: Archive, extract_archive: Archive, generate_image: ImageIcon, load_skill: Wand2, update_plan: ListChecks, deliver_file: FileDown, grep_files: Search, delete_path: Trash2, move_path: FileText, stop_process: SquareTerminal, read_process_log: SquareTerminal, spawn_agent: Bot, evaluate: Check, read_context: Brain, todo: ListChecks, search_history: Search };
const argSummary = (t: ToolCall) => {
  const a = t.args as Record<string, unknown>;
  const v = a.command ?? a.path ?? a.query ?? a.url ?? a.name ?? a.prompt ?? a.pattern ?? a.output ?? (Array.isArray(a.items) ? `${a.items.length} items` : "");
  return String(v).slice(0, 160);
};

function Think({ m }: { m: Msg }) {
  const [open, setOpen] = useState(false);
  const live = m.streaming && !m.content;
  useEffect(() => {
    const t = setTimeout(() => {
      if (live) setOpen(true);
      else if (m.content) setOpen(false);
    }, 0);
    return () => clearTimeout(t);
  }, [live, !!m.content]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m.think) return null;
  return (
    <div className="mb-3 overflow-hidden rounded-2xl bg-panel2/70 ring-1 ring-line">
      <button className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-[12.5px] font-medium text-muted" onClick={() => setOpen(!open)}>
        <Brain size={14} className={cx("text-violet-300", live && "blink")} />
        {live ? "Thinking…" : m.thinkMs ? `Thought for ${Math.max(1, Math.round(m.thinkMs / 1000))}s` : "Thought process"}
        <Disclosure open={open} size={14} className="ml-auto text-faint" />
      </button>
      {open && <div className="max-h-96 overflow-y-auto whitespace-pre-wrap px-4 pb-3 text-[12.5px] leading-relaxed text-muted">{m.think}</div>}
    </div>
  );
}

function ToolCard({ t }: { t: ToolCall }) {
  const [open, setOpen] = useState(false);
  const Icon = TOOL_ICON[t.name] ?? Wand2;
  return (
    <div className="overflow-hidden rounded-xl bg-panel2/70 ring-1 ring-line">
      <button className="flex w-full items-center gap-2.5 px-3 py-2 text-left" onClick={() => setOpen(!open)}>
        <span className={cx("grid h-6 w-6 flex-none place-items-center rounded-lg", t.status === "error" ? "bg-danger/15 text-danger" : "bg-accent/15 text-accent2")}>{t.status === "running" ? <Spinner size={12} /> : <Icon size={13} />}</span>
        <span className="font-mono text-[12px] font-semibold">{t.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-faint">{argSummary(t)}</span>
        {t.status === "ok" && <Check size={14} className="flex-none text-accent2" />}
        {t.status === "error" && <TriangleAlert size={14} className="flex-none text-danger" />}
        <Disclosure open={open} size={13} className="flex-none text-faint" />
      </button>
      {open && (
        <div className="space-y-2 px-3 pb-3">
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2.5 font-mono text-[11.5px] text-muted">{JSON.stringify(t.args, null, 2)}</pre>
          {t.output != null && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/40 p-2.5 font-mono text-[11.5px] text-emerald-100/90">{t.output}{(t.length ?? 0) > t.output.length ? `\n… (${t.length} chars total)` : ""}</pre>}
        </div>
      )}
    </div>
  );
}

function Activity({ m }: { m: Msg }) {
  const tools = m.tools ?? [];
  const [open, setOpen] = useState(true);
  if (!tools.length && !m.plan?.length && !m.steps?.length && !m.agentRuns?.length && !m.evaluations?.length && !m.verification && !m.todos?.length && !m.goal && !m.compaction) return null;
  const real = tools.filter((t) => t.name !== "update_plan");
  const done = m.plan?.filter((p) => p.status === "done").length ?? 0;
  return (
    <div className="mb-3 space-y-2">
      {m.steps?.map((s) => (
        <div key={s.id} className="flex items-center gap-2 rounded-xl bg-panel2/70 px-3 py-2 text-[12.5px] ring-1 ring-line">
          {s.status === "running" ? <Spinner size={12} /> : s.status === "error" ? <TriangleAlert size={14} className="text-danger" /> : <Globe size={14} className="text-accent2" />}
          <span className="font-medium">{s.label}</span><span className="min-w-0 flex-1 truncate text-faint">{s.detail}</span>
        </div>
      ))}
      {m.goal && (
        <div className="rounded-2xl bg-panel2/70 p-3.5 ring-1 ring-line">
          <div className="mb-1.5 flex items-center gap-2 text-[12.5px] font-semibold"><Target size={14} className="text-accent2" /> Goal</div>
          <div className="text-[12.5px] leading-relaxed text-fg/90">{m.goal}</div>
        </div>
      )}
      {!!m.todos?.length && (
        <div className="rounded-2xl bg-panel2/70 p-3.5 ring-1 ring-line">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-semibold"><ListChecks size={14} className="text-accent2" /> Todo list <span className="badge badge-blue">{m.todos.filter((t) => t.status === "done").length}/{m.todos.length}</span></div>
          <div className="space-y-1.5">
            {m.todos.map((t) => (
              <div key={t.id} className="flex items-start gap-2 text-[12.5px]">
                {t.status === "done" ? <Check size={14} className="mt-0.5 flex-none text-accent2" /> : t.status === "blocked" ? <TriangleAlert size={14} className="mt-0.5 flex-none text-warn" /> : t.status === "in_progress" ? <span className="mt-1 flex-none"><Spinner size={11} /></span> : <span className="mt-1 h-3 w-3 flex-none rounded-full ring-1 ring-faint" />}
                <span className={cx(t.status === "done" && "text-faint line-through", t.status === "in_progress" && "font-semibold")}>{t.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {!!m.compaction && (
        <div className="flex items-center gap-2 rounded-xl bg-panel2/70 px-3 py-2 text-[12px] text-muted ring-1 ring-line">
          <Scissors size={13} className="flex-none text-accent2" />
          <span className="min-w-0 flex-1">Context compacted to make room for the rest of the task</span>
          <span className="flex-none font-mono text-[11px] text-faint">{Math.round(m.compaction.before / 1000)}K → {Math.round(m.compaction.after / 1000)}K</span>
        </div>
      )}
      {!!m.plan?.length && (
        <div className="rounded-2xl bg-panel2/70 p-3.5 ring-1 ring-line">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-semibold"><ListChecks size={14} className="text-accent2" /> Plan <span className="badge badge-green">{done}/{m.plan.length}</span></div>
          <div className="space-y-1.5">
            {m.plan.map((p, i) => (
              <div key={i} className="flex items-start gap-2 text-[12.5px]">
                {p.status === "done" ? <Check size={14} className="mt-0.5 flex-none text-accent2" /> : p.status === "in_progress" ? <span className="mt-1 flex-none"><Spinner size={11} /></span> : <span className="mt-1 h-3 w-3 flex-none rounded-full ring-1 ring-faint" />}
                <span className={cx(p.status === "done" && "text-faint line-through", p.status === "in_progress" && "font-semibold")}>{p.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {!!m.agentRuns?.length && (
        <div className="rounded-2xl bg-panel2/70 p-3.5 ring-1 ring-line">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-semibold">
            <Bot size={14} className="text-accent2" /> Sub-agents <span className="badge badge-blue">{m.agentRuns.length}</span>
          </div>
          <div className="space-y-1.5">
            {m.agentRuns.map((a, i) => (
              <div key={i} className="flex items-start gap-2 text-[12.5px]">
                {a.ok === undefined ? <Spinner size={12} /> : a.ok ? <Check size={14} className="mt-0.5 flex-none text-accent2" /> : <TriangleAlert size={14} className="mt-0.5 flex-none text-danger" />}
                <span className="min-w-0 flex-1">
                  <b className="text-accent2">{a.agent}</b>
                  <span className="ml-1.5 text-muted">{a.task}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {!!m.evaluations?.length && (
        <div className="rounded-2xl bg-panel2/70 p-3.5 ring-1 ring-line">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-semibold"><Check size={14} className="text-accent2" /> Evaluations</div>
          <div className="space-y-1.5">
            {m.evaluations.map((e, i) => (
              <div key={i} className="flex items-start gap-2 text-[12.5px]">
                {e.passed ? <Check size={14} className="mt-0.5 flex-none text-accent2" /> : <TriangleAlert size={14} className="mt-0.5 flex-none text-danger" />}
                <span className="min-w-0 flex-1">
                  {e.expression}
                  {e.evidence && <span className="block text-[11px] text-faint">{e.evidence}</span>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {m.verification && (
        <VerificationCard v={m.verification} />
      )}
      {real.length > 0 && (
        <div>
          <button className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-muted" onClick={() => setOpen(!open)}><Bot size={13} className="text-accent2" /> Agent activity · {real.length} action{real.length > 1 ? "s" : ""}<Disclosure open={open} size={13} className="ml-0.5 text-faint" /></button>
          {open && <div className="space-y-1.5">{real.map((t) => <ToolCard key={t.id} t={t} />)}</div>}
        </div>
      )}
    </div>
  );
}

function VerificationCard({ v }: { v: { output: string; ok: boolean } }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cx("overflow-hidden rounded-2xl ring-1", v.ok ? "bg-accent/8 ring-accent/30" : "bg-danger/8 ring-danger/30")}>
      <button className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[12.5px]" onClick={() => setOpen(!open)}>
        <span className={cx("grid h-6 w-6 flex-none place-items-center rounded-lg", v.ok ? "bg-accent/20 text-accent2" : "bg-danger/20 text-danger")}>
          {v.ok ? <Check size={13} /> : <TriangleAlert size={13} />}
        </span>
        <span className="font-semibold">{v.ok ? "Independent verification passed" : "Verification found problems"}</span>
        <Disclosure open={open} size={13} className="ml-auto flex-none text-faint" />
      </button>
      {open && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-line px-3.5 py-3 font-mono text-[11.5px] text-muted">{v.output}</pre>}
    </div>
  );
}

function Btn({ title, onClick, children, active, danger }: { title: string; onClick: () => void; children: React.ReactNode; active?: boolean; danger?: boolean }) {
  return <button title={title} onClick={onClick} className={cx("grid h-7 min-w-7 place-items-center gap-1 rounded-lg px-1.5 text-muted transition hover:bg-panel3 hover:text-fg", active && "text-accent2", danger && "hover:!text-danger")}>{children}</button>;
}

type Props = {
  m: Msg;
  last: boolean;
  speaking: boolean;
  onEdit: (id: string, text: string) => void;
  onDelete: (id: string) => void;
  onResend: (id: string) => void;
  onRegen: (id: string) => void;
  onContinue: () => void;
  onSpeak: (id: string, text: string) => void;
  /** Saves the code in this answer into the workspace as a real project. */
  onSaveFiles?: (content: string) => void;
  onFeedback: (id: string, v: "up" | "down") => void;
  onRetry: () => void;
};

function MessageViewBase({ m, last, speaking, onEdit, onDelete, onResend, onRegen, onContinue, onSpeak, onFeedback, onRetry, onSaveFiles }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const [copied, setCopied] = useState("");
  const [menu, setMenu] = useState(false);
  const [alt, setAlt] = useState<number | null>(null);
  const flash = (k: string) => { setCopied(k); setTimeout(() => setCopied(""), 1300); };
  const blocks = m.role === "assistant" ? extractCodeBlocks(m.content) : [];
  const shown = alt !== null && m.alts?.[alt] != null ? m.alts[alt] : m.content;
  const versions = (m.alts?.length ?? 0) + 1;
  const vIdx = alt === null ? versions - 1 : alt;

  if (m.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-1.5 anim-up">
        {!!m.attachments?.length && (
          <div className="flex max-w-[92%] flex-wrap justify-end gap-2">
            {m.attachments.map((a, i) => a.kind === "image" && a.dataUrl ? <img key={i} src={a.dataUrl} alt={a.name} className="max-h-48 max-w-[260px] rounded-2xl object-cover ring-1 ring-line2" /> : <div key={i} className="flex items-center gap-2 rounded-xl bg-panel2 px-3 py-2 text-[12px] ring-1 ring-line"><FileText size={14} className="text-accent2" /><span className="max-w-[180px] truncate">{a.name}</span><span className="text-faint">{fmtBytes(a.size)}</span></div>)}
          </div>
        )}
        {editing ? (
          <div className="w-full max-w-[92%] rounded-2xl bg-panel2 p-3 ring-1 ring-accent/40 sm:max-w-[80%]">
            <textarea autoFocus className="w-full resize-y bg-transparent text-[14.5px] leading-relaxed outline-none" rows={Math.min(14, Math.max(3, draft.split("\n").length))} value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="mt-2 flex justify-end gap-2"><button className="btn btn-sm" onClick={() => { setEditing(false); setDraft(m.content); }}>Cancel</button><button className="btn btn-primary btn-sm" disabled={!draft.trim()} onClick={() => { setEditing(false); onEdit(m.id, draft); }}>Save &amp; resend</button></div>
          </div>
        ) : (
          m.content && <div className="max-w-[92%] whitespace-pre-wrap break-words rounded-3xl rounded-tr-lg bg-gradient-to-br from-emerald-500/20 to-emerald-600/10 px-4 py-2.5 text-[14.5px] leading-relaxed ring-1 ring-accent/25 sm:max-w-[80%]">{m.content}</div>
        )}
        {!editing && (
          <div className="flex items-center gap-0.5 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
            <Btn title="Copy" onClick={() => { copyText(m.content); flash("c"); }}>{copied === "c" ? <Check size={14} className="text-accent2" /> : <Copy size={14} />}</Btn>
            <Btn title="Edit" onClick={() => { setDraft(m.content); setEditing(true); }}><Pencil size={14} /></Btn>
            <Btn title="Resend" onClick={() => onResend(m.id)}><RotateCcw size={14} /></Btn>
            <Btn title="Delete" danger onClick={() => onDelete(m.id)}><Trash2 size={14} /></Btn>
          </div>
        )}
      </div>
    );
  }

  const badModel = m.model;
  return (
    <div className="group anim-up">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-lg bg-gradient-to-br from-emerald-400 to-sky-500"><Sparkles size={13} className="text-white" /></span>
        {badModel ? (
          <>
            <span className="text-[12.5px] font-semibold">{badModel.model}</span>
            <span className="badge">{badModel.providerName}</span>
            {badModel.requested && badModel.requested !== `${badModel.provider}::${badModel.model}` && badModel.via && badModel.via !== "direct" && <span className="badge badge-blue" title={`Requested: ${badModel.requested}`}>via {badModel.requested === "auto" ? "auto chain" : badModel.requested}</span>}
          </>
        ) : <span className="text-[12.5px] font-semibold text-muted">{m.streaming ? "Connecting…" : "Assistant"}</span>}
        {m.streaming && <Spinner size={12} />}
        {m.mode?.agent && <span className="badge badge-violet"><Bot size={10} /> agent</span>}
      </div>
      <Think m={{ ...m, content: shown }} />
      <Activity m={m} />
      {shown ? <div className={m.streaming ? "cursor-wrap" : ""}><Markdown text={shown} streaming={m.streaming} /></div> : m.streaming && !m.think && !m.tools?.length && !m.steps?.length ? <div className="flex gap-1.5 py-2"><span className="dot bg-accent blink" /><span className="dot bg-accent blink [animation-delay:.2s]" /><span className="dot bg-accent blink [animation-delay:.4s]" /></div> : null}
      {!!m.notices?.length && <div className="mt-2 space-y-1">{m.notices.slice(-4).map((n, i) => <div key={i} className="flex items-start gap-1.5 text-[11.5px] text-faint"><CornerDownRight size={12} className="mt-0.5 flex-none" />{n}</div>)}</div>}
      {!!m.files?.length && (
        <div className="mt-3 flex flex-wrap gap-2">
          {m.files.map((f) => (
            <a key={f.path} href={`/api/workspace/download?path=${encodeURIComponent(f.path)}`} className="flex items-center gap-2.5 rounded-xl bg-panel2 px-3 py-2 ring-1 ring-line transition hover:ring-accent/40">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent/15 text-accent2">{/\.(zip|tar|gz)$/i.test(f.name) ? <Archive size={16} /> : <FileText size={16} />}</span>
              <span><span className="block max-w-[200px] truncate text-[12.5px] font-semibold">{f.name}</span><span className="text-[11px] text-faint">{fmtBytes(f.size)} · Download</span></span>
              <Download size={14} className="text-muted" />
            </a>
          ))}
        </div>
      )}
      {!!m.sources?.length && (
        <div className="mt-3"><div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-muted"><Globe size={12} /> Sources</div>
          <div className="flex flex-wrap gap-1.5">{m.sources.map((s, i) => { let host = ""; try { host = new URL(s.url).hostname.replace(/^www\./, ""); } catch { /* */ } return <a key={i} href={s.url} target="_blank" rel="noreferrer" title={s.title} className="flex max-w-[260px] items-center gap-1.5 rounded-lg bg-panel2 px-2.5 py-1.5 text-[11.5px] ring-1 ring-line hover:ring-accent/40"><span className="font-bold text-accent2">{i + 1}</span><span className="truncate">{host || s.title}</span></a>; })}</div></div>
      )}
      {m.error && (
        <div className="mt-3 rounded-2xl bg-danger/10 p-4 ring-1 ring-danger/30">
          <div className="flex items-start gap-2 text-[13px] font-semibold text-red-300"><TriangleAlert size={16} className="mt-0.5 flex-none" /><span className="break-words">{m.error.message}</span></div>
          {!!m.error.reasons?.length && <ul className="mt-2 space-y-1 text-[12px] text-red-200/80">{m.error.reasons.map((r, i) => <li key={i}><b>{r.provider} · {r.model}</b> – {r.reason}</li>)}</ul>}
          <div className="mt-3 flex flex-wrap gap-2"><button className="btn btn-sm" onClick={onRetry}><RefreshCw size={13} /> Retry</button><span className="self-center text-[11.5px] text-faint">Details are in the Logs panel.</span></div>
        </div>
      )}
      {!m.streaming && (
        <div className="mt-2 flex flex-wrap items-center gap-0.5">
          {versions > 1 && <div className="mr-1 flex items-center gap-0.5 text-[11.5px] text-muted"><button disabled={vIdx === 0} className="px-1 disabled:opacity-30" onClick={() => setAlt(vIdx - 1)}>‹</button>{vIdx + 1}/{versions}<button disabled={vIdx === versions - 1} className="px-1 disabled:opacity-30" onClick={() => setAlt(vIdx + 1 === versions - 1 ? null : vIdx + 1)}>›</button></div>}
          <div className="relative">
            <Btn title="Copy" onClick={() => setMenu(!menu)}>{copied === "c" ? <Check size={14} className="text-accent2" /> : <Copy size={14} />}<SelectChevron open={menu} size={11} /></Btn>
            {menu && (<><div className="fixed inset-0 z-40" onClick={() => setMenu(false)} /><div className="menu anim-pop absolute bottom-full left-0 z-50 mb-1 w-48 overflow-hidden p-1">
              <button className="row-hover flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]" onClick={() => { copyText(shown); flash("c"); setMenu(false); }}><Copy size={13} /> Copy as Markdown</button>
              <button className="row-hover flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]" onClick={() => { copyText(mdToPlain(shown)); flash("c"); setMenu(false); }}><FileText size={13} /> Copy as plain text</button>
              <button className="row-hover flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]" onClick={() => { downloadBlob("response.md", shown, "text/markdown"); setMenu(false); }}><Download size={13} /> Download .md</button>
              <button className="row-hover flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]" onClick={() => { downloadBlob("response.txt", mdToPlain(shown)); setMenu(false); }}><Download size={13} /> Download .txt</button>
              {blocks.length > 0 && <button className="row-hover flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]" onClick={() => { zipBlocks(blocks); setMenu(false); }}><Archive size={13} /> All code ({blocks.length}) as ZIP</button>}
              {blocks.length > 0 && onSaveFiles && <button className="row-hover flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12.5px]" onClick={() => { onSaveFiles(shown); setMenu(false); }}><Save size={13} /> Save to workspace</button>}
            </div></>)}
          </div>
          <Btn title={speaking ? "Stop reading" : "Read aloud"} active={speaking} onClick={() => onSpeak(m.id, shown)}>{speaking ? <VolumeX size={14} /> : <Volume2 size={14} />}</Btn>
          <Btn title="Regenerate" onClick={() => onRegen(m.id)}><RefreshCw size={14} /></Btn>
          {(m.finish === "length" || m.finish === "step_limit" || m.finish === "aborted" || m.finish === "budget") && last && (
            <button className="btn btn-sm btn-primary ml-1" onClick={onContinue}>
              <Play size={12} /> Continue{(m.finish === "budget" || m.finish === "length") ? " the task" : ""}
            </button>
          )}
          <Btn title="Good response" active={m.feedback === "up"} onClick={() => onFeedback(m.id, "up")}><ThumbsUp size={14} className={m.feedback === "up" ? "fill-current" : ""} /></Btn>
          <Btn title="Bad response" active={m.feedback === "down"} onClick={() => onFeedback(m.id, "down")}><ThumbsDown size={14} className={m.feedback === "down" ? "fill-current" : ""} /></Btn>
          <Btn title="Delete" danger onClick={() => onDelete(m.id)}><Trash2 size={14} /></Btn>
          {m.stats && <span className="ml-2 hidden text-[11px] text-faint sm:inline">{(m.stats.ms / 1000).toFixed(1)}s · {m.stats.promptTokens + m.stats.completionTokens} tok{m.stats.steps ? ` · ${m.stats.steps} steps` : ""}{m.stats.continuations ? ` · ${m.stats.continuations}× auto-continued` : ""}</span>}
        </div>
      )}
    </div>
  );
}

export const MessageView = memo(MessageViewBase, (a, b) => a.m === b.m && a.last === b.last && a.speaking === b.speaking);

export function AttachmentChip({ a, onRemove }: { a: Attachment; onRemove: () => void }) {
  return (
    <div className="group relative flex items-center gap-2 rounded-xl bg-panel2 py-1.5 pl-1.5 pr-8 ring-1 ring-line">
      {a.kind === "image" && a.dataUrl ? <img src={a.dataUrl} alt="" className="h-9 w-9 rounded-lg object-cover" /> : <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent/15 text-accent2">{a.kind === "archive" ? <Archive size={16} /> : <FileText size={16} />}</span>}
      <span className="min-w-0"><span className="block max-w-[140px] truncate text-[12px] font-medium">{a.name}</span><span className="block text-[10.5px] text-faint">{a.note ?? fmtBytes(a.size)}</span></span>
      <button className="absolute right-1.5 top-1.5 rounded-full p-0.5 text-faint hover:bg-panel3 hover:text-fg" onClick={onRemove} aria-label="Remove"><X size={13} /></button>
    </div>
  );
}
