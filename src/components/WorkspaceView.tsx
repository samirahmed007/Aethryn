"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Code2, Download, Eye, File as FileIcon, FileCode2, Folder, FolderCode, FolderOpen, Globe, Image as ImageIcon,
  Layers, Pencil, Play, Plus, RefreshCw, Rocket, Search, Square, Terminal, Trash2, Upload, Wand2, X,
} from "lucide-react";
import { CodeViewer, type CodeFile } from "./CodeViewer";
import { SessionFilesPanel } from "./SessionFiles";
import { Empty, Modal, PageHeader, PanelToggle, Spinner, Tabs, Toggle, cx, useToast } from "./ui";
import { api, fmtBytes, useLocalStorage } from "@/lib/client";
import type { SkillRow } from "@/lib/types";

type Node = { name: string; path: string; type: "dir" | "file"; size?: number; children?: Node[] };
type Project = {
  id: string;
  name: string;
  kind: "chat" | "manual" | "media";
  description?: string;
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
  files: number;
  size: number;
};
type Skill = { id: string; name: string; description: string; instructions: string; builtin: boolean; enabled: boolean };
const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

/**
 * The workspace.
 *
 * Every project is a real folder with real files. This page is the manager for them: pick a
 * project, browse it, read and edit the code, preview a page that was built, and keep the
 * skills that shape how the agent works.
 */
export function WorkspaceView() {
  const [tab, setTab] = useState<"projects" | "chats" | "terminal" | "skills">("projects");
  return (
    <div className="h-full overflow-y-auto md:overflow-hidden">
      <div className="mx-auto flex h-full max-w-[1600px] flex-col p-4 md:p-6">
        <PageHeader
          icon={<FolderCode size={20} />}
          title="Workspace"
          subtitle="Named projects with real files – browse them, edit them, preview them and publish them."
          actions={<Tabs value={tab} onChange={setTab} tabs={[{ id: "projects", label: "Projects" }, { id: "chats", label: "Chats" }, { id: "terminal", label: "Terminal" }, { id: "skills", label: "Skills" }]} />}
        />
        <div className="min-h-0 flex-1">{tab === "projects" ? <Projects /> : tab === "chats" ? <Chats /> : tab === "terminal" ? <Term /> : <Skills />}</div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                  projects                                   */
/* -------------------------------------------------------------------------- */

function Projects() {
  const toast = useToast();
  const [list, setList] = useState<Project[]>([]);
  const [active, setActive] = useState<string>("");
  const [tree, setTree] = useState<Node[]>([]);
  const [file, setFile] = useState<CodeFile | null>(null);
  const [view, setView] = useState<"code" | "preview">("code");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "chat" | "manual" | "media">("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState("");
  const [listOpen, setListOpen] = useLocalStorage("aeth.ws.list", true);
  const upRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<{ projects: Project[] }>("/api/projects", { quiet: true });
      setList(r.projects ?? []);
      setActive((a) => (a && (r.projects ?? []).some((p) => p.id === a) ? a : (r.projects ?? []).find((p) => p.kind !== "media")?.id ?? (r.projects ?? [])[0]?.id ?? ""));
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const loadTree = useCallback(async () => {
    if (!active) {
      setTree([]);
      return;
    }
    try {
      const r = await api<{ tree: Node[] }>(`/api/projects/${active}`, { quiet: true });
      setTree(r.tree ?? []);
    } catch {
      setTree([]);
    }
  }, [active]);

  useEffect(() => {
    const t = setTimeout(() => {
      setFile(null);
      void loadTree();
    }, 0);
    return () => clearTimeout(t);
  }, [loadTree]);

  const project = list.find((p) => p.id === active) ?? null;

  const read = async (p: string) => {
    if (!active) return;
    if (IMG.test(p)) {
      setFile({ path: p, text: "", size: 0, binary: true });
      return;
    }
    try {
      const r = await api<{ path: string; text: string; size: number; binary: boolean }>(`/api/projects/${active}?file=${encodeURIComponent(p)}`, { quiet: true });
      setFile({ path: r.path, text: r.text ?? "", size: r.size, binary: r.binary, original: r.text ?? "" });
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const save = async (path: string, content: string) => {
    if (!active) return;
    setSaving(true);
    try {
      await api(`/api/projects/${active}`, { method: "POST", json: { action: "write", path, content } });
      setFile((f) => (f && f.path === path ? { ...f, text: content, original: content } : f));
      toast(`Saved ${path}`, "ok");
      void loadTree();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setSaving(false);
    }
  };

  const create = async () => {
    const name = prompt("Name for the new project");
    if (!name) return;
    try {
      const r = await api<{ project: Project }>("/api/projects", { method: "POST", json: { action: "create", name } });
      await load();
      setActive(r.project.id);
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const remove = async (p: Project) => {
    if (!confirm(`Delete the project “${p.name}” and everything in it?`)) return;
    try {
      await api(`/api/projects/${p.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return list.filter((p) => (kind === "all" || p.kind === kind) && (!t || p.name.toLowerCase().includes(t) || (p.description ?? "").toLowerCase().includes(t)));
  }, [list, q, kind]);

  const render = (nodes: Node[], depth = 0): React.ReactNode =>
    nodes.map((n) => (
      <div key={n.path}>
        <div
          className={cx("group flex cursor-pointer items-center gap-1.5 rounded-lg py-1.5 pr-1 text-[12.5px]", file?.path === n.path ? "bg-accent/12 text-accent2" : "hover:bg-panel2")}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => (n.type === "dir" ? setOpen((s) => { const x = new Set(s); if (x.has(n.path)) x.delete(n.path); else x.add(n.path); return x; }) : void read(n.path))}
        >
          {n.type === "dir" ? <Folder size={14} className="flex-none text-warn" /> : <FileIcon size={14} className="flex-none text-faint" />}
          <span className="min-w-0 flex-1 truncate">{n.name}</span>
          {n.type === "file" && <span className="hidden text-[10px] text-faint group-hover:inline">{fmtBytes(n.size ?? 0)}</span>}
          <a href={`/api/workspace/download?path=${encodeURIComponent(n.path)}&root=project:${encodeURIComponent(active)}`} onClick={(e) => e.stopPropagation()} className="hidden text-faint hover:text-fg group-hover:block" title="Download"><Download size={12} /></a>
          <button
            className="hidden text-faint hover:text-danger group-hover:block"
            title="Delete"
            onClick={async (e) => {
              e.stopPropagation();
              if (!confirm(`Delete ${n.path}?`)) return;
              await api(`/api/projects/${active}`, { method: "POST", json: { action: "delete", path: n.path }, quiet: true });
              if (file?.path === n.path) setFile(null);
              void loadTree();
            }}
          >
            <Trash2 size={12} />
          </button>
        </div>
        {n.type === "dir" && open.has(n.path) && render(n.children ?? [], depth + 1)}
      </div>
    ));

  const entry = useMemo(() => {
    const paths: string[] = [];
    const walk = (nodes: Node[]) => {
      for (const n of nodes) {
        paths.push(n.path);
        if (n.children) walk(n.children);
      }
    };
    walk(tree);
    for (const c of ["index.html", "dist/index.html", "build/index.html", "out/index.html", "public/index.html"]) if (paths.includes(c)) return c;
    return paths.find((p) => p.endsWith(".html")) ?? "";
  }, [tree]);

  return (
    <div className="flex h-[calc(100dvh-230px)] min-h-[480px] gap-0">
      {/* project list */}
      <div className={cx("relative flex-none transition-[width] duration-200", listOpen ? "w-[268px]" : "w-0")}>
        <div className={cx("card flex h-full flex-col overflow-hidden", !listOpen && "invisible")}>
          <div className="space-y-2 border-b border-line p-2.5">
            <div className="flex gap-1.5">
              <button className="btn btn-sm flex-1" onClick={create}><Plus size={13} /> New project</button>
              <button className="btn btn-sm btn-icon" title="Refresh" onClick={load}><RefreshCw size={13} className={loading ? "animate-spin" : ""} /></button>
            </div>
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
              <input className="input !h-8 !pl-8 text-[12px]" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="flex gap-1">
              {(["all", "chat", "manual", "media"] as const).map((k) => (
                <button key={k} onClick={() => setKind(k)} className={cx("rounded-md px-2 py-1 text-[11px] font-semibold capitalize", kind === k ? "bg-accent/15 text-accent2" : "text-muted hover:text-fg")}>
                  {k}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {shown.map((p) => (
              <div key={p.id} onClick={() => setActive(p.id)} className={cx("group cursor-pointer rounded-xl px-2.5 py-2 transition", p.id === active ? "bg-accent/12" : "hover:bg-panel2")}>
                <div className="flex items-center gap-2">
                  {p.kind === "media" ? <ImageIcon size={14} className="flex-none text-violet-400" /> : p.kind === "chat" ? <Layers size={14} className="flex-none text-accent2" /> : <FolderCode size={14} className="flex-none text-warn" />}
                  {renaming === p.id ? (
                    <input
                      autoFocus
                      className="input !h-6 flex-1 !px-1.5 !text-[12px]"
                      defaultValue={p.name}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={async (e) => {
                        const t = e.target.value.trim() || p.name;
                        setRenaming("");
                        await api(`/api/projects/${p.id}`, { method: "PATCH", json: { action: "rename", name: t }, quiet: true });
                        void load();
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(""); }}
                    />
                  ) : (
                    <span className={cx("min-w-0 flex-1 truncate text-[12.5px] font-medium", p.id === active && "text-accent2")}>{p.name}</span>
                  )}
                  <span className="hidden flex-none items-center gap-0.5 group-hover:flex">
                    <button className="rounded-md p-1 text-faint hover:bg-panel3 hover:text-fg" title="Rename" onClick={(e) => { e.stopPropagation(); setRenaming(p.id); }}><Pencil size={12} /></button>
                    <button className="rounded-md p-1 text-faint hover:bg-panel3 hover:text-danger" title="Delete" onClick={(e) => { e.stopPropagation(); void remove(p); }}><Trash2 size={12} /></button>
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 pl-[22px] text-[10.5px] text-faint">
                  <span>{p.files} file{p.files === 1 ? "" : "s"}</span>
                  <span>·</span>
                  <span>{fmtBytes(p.size)}</span>
                  <span>·</span>
                  <span>{new Date(p.updatedAt).toLocaleDateString()}</span>
                </div>
              </div>
            ))}
            {!shown.length && !loading && <div className="px-3 py-8 text-center text-[12px] leading-relaxed text-faint">No projects yet.<br />Save the files from a conversation, or create one here.</div>}
            {loading && <div className="flex justify-center py-8"><Spinner /></div>}
          </div>
        </div>
      </div>
      <div className="relative w-0">
        <PanelToggle side="left" open={listOpen} onClick={() => setListOpen(!listOpen)} label="projects" className="absolute -left-[13px] top-[54px] z-20" />
      </div>

      {/* editor */}
      <div className="card ml-3 flex min-w-0 flex-1 flex-col overflow-hidden">
        {!project ? (
          <Empty icon={<FolderCode size={20} />} title="Pick a project" hint="Every project is a folder with real files. Open one to browse, edit and preview it." />
        ) : (
          <>
            <div className="flex flex-none flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
              <FolderOpen size={15} className="text-warn" />
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{project.name}</span>
              {project.description && <span className="hidden max-w-[280px] truncate text-[11.5px] text-faint lg:block">{project.description}</span>}
              <div className="flex rounded-lg bg-panel2 p-0.5">
                <button className={cx("flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold", view === "code" ? "bg-panel3 text-fg" : "text-muted")} onClick={() => setView("code")}><Code2 size={12} /> Code</button>
                <button className={cx("flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold", view === "preview" ? "bg-panel3 text-fg" : "text-muted")} onClick={() => setView("preview")}><Eye size={12} /> Preview</button>
              </div>
              <input ref={upRef} type="file" multiple hidden onChange={async (e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                if (!files.length) return;
                const fd = new FormData();
                fd.set("dir", "");
                for (const f of files) fd.append("files", f);
                await api(`/api/workspace/upload?project=${encodeURIComponent(project.id)}`, { method: "POST", body: fd });
                void loadTree();
                toast("Uploaded", "ok");
              }} />
              <button className="btn btn-sm" onClick={() => upRef.current?.click()}><Upload size={13} /> Upload</button>
              <a className="btn btn-sm" href={`/api/workspace/download?path=&root=project:${encodeURIComponent(project.id)}&zip=1`}><Download size={13} /> ZIP</a>
            </div>

            <div className="flex min-h-0 flex-1">
              {/* tree */}
              <div className="w-[240px] flex-none overflow-y-auto border-r border-line px-1.5 py-2">
                <div className="mb-1 px-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-faint">Files</div>
                {tree.length ? render(tree) : <div className="px-2 py-6 text-center text-[11.5px] leading-relaxed text-faint">This project is empty.<br />Upload a file, or ask the agent to build in it.</div>}
              </div>
              {/* content */}
              <div className="min-w-0 flex-1">
                {view === "code" ? (
                  <CodeViewer file={file} saving={saving} onSave={save} onRevert={() => file && setFile({ ...file, text: file.original ?? file.text })} />
                ) : entry ? (
                  <iframe title="Preview" src={`/api/preview/project/${encodeURIComponent(project.id)}/${entry.split("/").map(encodeURIComponent).join("/")}`} sandbox="allow-scripts allow-forms allow-modals allow-popups allow-same-origin" className="h-full w-full border-0 bg-white" />
                ) : (
                  <Empty icon={<Globe size={20} />} title="Nothing to preview" hint="Build a page in this project and it will appear here." />
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* --------------------------------- chats ---------------------------------- */

type ChatFiles = { id: string; files: number; size: number; updatedAt: number };

/**
 * The files the conversations produced.
 *
 * Every conversation owns a workspace, and in a plain chat the code an answer wrote is filed
 * there under a folder named after the chat. This panel lists those folders so the work stays
 * reachable after the scroll-back is gone.
 */
function Chats() {
  const toast = useToast();
  const [list, setList] = useState<ChatFiles[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<{ sessions: ChatFiles[] }>("/api/sessions", { quiet: true });
      setList(r.sessions ?? []);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const shown = list.filter((c) => c.id.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="grid min-h-0 grid-cols-1 gap-4 md:grid-cols-[280px_1fr]">
      <div className="panel flex min-h-0 flex-col overflow-hidden">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Search size={13} className="text-faint" />
          <input className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-faint" placeholder="Search chats…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn btn-ghost btn-icon btn-sm !h-6 !w-6" title="Refresh" onClick={() => void load()}><RefreshCw size={12} className={loading ? "animate-spin" : ""} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {loading && !list.length && <div className="grid place-items-center py-8"><Spinner size={16} /></div>}
          {shown.map((c) => (
            <button
              key={c.id}
              onClick={() => setOpen(c.id)}
              className={cx("group mb-1 flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left", open === c.id ? "bg-accent/12 text-accent2" : "hover:bg-panel2")}
            >
              <Layers size={14} className="flex-none text-accent2" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium">{c.id}</span>
                <span className="block text-[10.5px] text-faint">{c.files} file{c.files === 1 ? "" : "s"} · {fmtBytes(c.size)} · {new Date(c.updatedAt).toLocaleDateString()}</span>
              </span>
            </button>
          ))}
          {!loading && !shown.length && <div className="px-3 py-8 text-center text-[12px] leading-relaxed text-faint">No chat files yet.<br />Ask for something in the Playground – the code it writes is filed here, under the name of the chat.</div>}
        </div>
      </div>
      <div className="panel min-h-0 overflow-hidden">
        {open ? (
          <SessionFilesPanel sessionId={open} open={!!open} onClose={() => setOpen("")} onError={(m) => m && toast(m, "err")} />
        ) : (
          <Empty icon={<Layers size={22} />} title="Pick a chat" hint="Its workspace opens here: the files it produced, with a preview for pages." />
        )}
      </div>
    </div>
  );
}

/*                                  terminal                                   */
/* -------------------------------------------------------------------------- */

function Term() {
  const [cmd, setCmd] = useState("");
  const [cwd, setCwd] = useState("");
  const [out, setOut] = useState("Aethryn terminal – commands run inside the workspace.\n");
  const [running, setRunning] = useState(false);
  const [hist, setHist] = useLocalStorage<string[]>("aeth.term.hist", []);
  const ac = useRef<AbortController | null>(null);
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [out]);
  const run = async (c: string) => {
    if (!c.trim() || running) return;
    setRunning(true);
    setHist((h) => [c, ...h.filter((x) => x !== c)].slice(0, 40));
    setOut((o) => o + `\n$ ${c}\n`);
    ac.current = new AbortController();
    try {
      const res = await fetch("/api/workspace/exec", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: c, cwd }), signal: ac.current.signal });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      for (;;) { const { done, value } = await reader.read(); if (done) break; setOut((o) => (o + dec.decode(value)).slice(-400000)); }
    } catch (e) { setOut((o) => o + `\n[${(e as Error).name === "AbortError" ? "stopped" : (e as Error).message}]\n`); }
    setRunning(false);
    setCmd("");
  };
  const quick = ["ls -la", "node -v && npm -v && python3 --version", "npm init -y", "git init"];
  return (
    <div className="card flex h-[calc(100dvh-230px)] min-h-[380px] flex-col overflow-hidden">
      <pre ref={box} className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-[#05080c] p-4 font-mono text-[12.5px] leading-relaxed text-emerald-100">{out}{running && <span className="cursor" />}</pre>
      <div className="space-y-2 p-3">
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto">{quick.map((q) => <button key={q} className="btn btn-sm flex-none font-mono !text-[11px]" onClick={() => setCmd(q)}>{q}</button>)}<button className="btn btn-sm btn-ghost flex-none" onClick={() => setOut("")}>Clear</button></div>
        <div className="flex gap-2">
          <input className="input !w-28 font-mono sm:!w-40" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="cwd (root)" />
          <input className="input flex-1 font-mono" value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") run(cmd); if (e.key === "ArrowUp" && hist[0] && !cmd) setCmd(hist[0]); }} placeholder="Run a command…  (↑ for last)" />
          {running ? <button className="btn btn-danger" onClick={() => ac.current?.abort()}><Square size={14} /> Stop</button> : <button className="btn btn-primary" onClick={() => run(cmd)}><Play size={14} /> Run</button>}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                   skills                                    */
/* -------------------------------------------------------------------------- */

function Skills() {
  const toast = useToast();
  const [list, setList] = useState<Skill[]>([]);
  const [edit, setEdit] = useState<Partial<SkillRow> | null>(null);
  const [view, setView] = useState<Skill | null>(null);
  const load = () => api<Skill[]>("/api/skills").then(setList);
  useEffect(() => { load(); }, []);
  return (
    <div className="h-[calc(100dvh-230px)] min-h-[380px] overflow-y-auto">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-[12.5px] text-muted">Skills are reusable expertise packs. The agent sees each skill&apos;s name &amp; description and loads the full instructions on demand (progressive disclosure, like Claude Skills).</p>
        <button className="btn btn-primary" onClick={() => setEdit({ name: "", description: "", instructions: "" })}><Plus size={14} /> New skill</button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {list.map((s) => (
          <div key={s.id} className="card flex flex-col gap-2 p-4">
            <div className="flex items-center gap-2"><Wand2 size={15} className="text-accent2" /><span className="flex-1 truncate font-mono text-[13px] font-semibold">{s.name}</span>{s.builtin ? <span className="badge">built-in</span> : <span className="badge badge-violet">custom</span>}<Toggle small on={s.enabled} onChange={async (v) => { await api("/api/skills", { method: "PATCH", json: { id: s.id, builtin: s.builtin, enabled: v } }); load(); }} /></div>
            <p className="line-clamp-2 text-[12.5px] text-muted">{s.description}</p>
            <div className="mt-auto flex gap-1.5">
              <button className="btn btn-sm" onClick={() => setView(s)}>View</button>
              {!s.builtin && <button className="btn btn-sm" onClick={() => setEdit(s)}><Pencil size={12} /> Edit</button>}
              {!s.builtin && <button className="btn btn-sm btn-danger" onClick={async () => { if (confirm("Delete skill?")) { await api(`/api/skills?id=${s.id}`, { method: "DELETE" }); load(); } }}><Trash2 size={12} /></button>}
            </div>
          </div>
        ))}
      </div>
      <Modal open={!!view} onClose={() => setView(null)} wide title={view?.name ?? ""}><pre className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-muted">{view?.instructions}</pre></Modal>
      {edit && <SkillModal initial={edit} onClose={() => setEdit(null)} onSave={async (d) => { if (edit.id) await api("/api/skills", { method: "PATCH", json: { id: edit.id, ...d } }); else await api("/api/skills", { json: d }); setEdit(null); toast("Skill saved"); load(); }} />}
    </div>
  );
}

function SkillModal({ initial, onClose, onSave }: { initial: Partial<SkillRow>; onClose: () => void; onSave: (d: { name: string; description: string; instructions: string }) => void }) {
  const [d, setD] = useState({ name: initial.name ?? "", description: initial.description ?? "", instructions: initial.instructions ?? "" });
  return (
    <Modal open onClose={onClose} wide title={initial.id ? "Edit skill" : "New skill"} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!d.name || !d.instructions} onClick={() => onSave(d)}>Save</button></>}>
      <div className="space-y-3">
        <div><label className="label">Name (kebab-case)</label><input className="input font-mono" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></div>
        <div><label className="label">Description – when should the agent use it?</label><input className="input" value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></div>
        <div><label className="label">Instructions (Markdown)</label><textarea className="input font-mono !text-[12.5px]" rows={12} value={d.instructions} onChange={(e) => setD({ ...d, instructions: e.target.value })} /></div>
      </div>
    </Modal>
  );
}
