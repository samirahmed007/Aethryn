"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { FolderCode, File as FileIcon, Folder, FolderOpen, Plus, FolderPlus, Upload, Download, Trash2, RefreshCw, Save, Play, Square, Pencil, TerminalSquare, Wand2, X } from "lucide-react";
import { Chevron } from "./icons";
import { Checkbox, CopyBtn, Empty, Modal, PageHeader, PanelToggle, Spinner, Tabs, Toggle, cx, useToast } from "./ui";
import { api, fmtBytes, useLocalStorage } from "@/lib/client";
import type { SkillRow } from "@/lib/types";

type Node = { name: string; path: string; type: "dir" | "file"; size?: number; children?: Node[] };
type Skill = { id: string; name: string; description: string; instructions: string; builtin: boolean; enabled: boolean };
const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

export function WorkspaceView() {
  const [tab, setTab] = useState<"files" | "terminal" | "skills">("files");
  return (
    <div className="h-full overflow-y-auto md:overflow-hidden">
      <div className="mx-auto flex h-full max-w-[1400px] flex-col p-4 md:p-6">
        <PageHeader icon={<FolderCode size={20} />} title="Workspace" subtitle="The agent's persistent sandbox – build, install, run and test real projects." actions={<Tabs value={tab} onChange={setTab} tabs={[{ id: "files", label: "Files" }, { id: "terminal", label: "Terminal" }, { id: "skills", label: "Skills" }]} />} />
        <div className="min-h-0 flex-1">{tab === "files" ? <Files /> : tab === "terminal" ? <Term /> : <Skills />}</div>
      </div>
    </div>
  );
}

function Files() {
  const toast = useToast();
  const [tree, setTree] = useState<Node[]>([]);
  const [root, setRoot] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [file, setFile] = useState<{ path: string; text: string; binary: boolean; size: number } | null>(null);
  const [draft, setDraft] = useState("");
  const [panel, setPanel] = useLocalStorage("aeth.ws.tree", true);
  const [busy, setBusy] = useState(false);
  const upRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api<{ root: string; tree: Node[] }>("/api/workspace").then((r) => { setTree(r.tree); setRoot(r.root); }), []);
  useEffect(() => { load(); }, [load]);
  const read = async (p: string) => {
    if (IMG.test(p)) return setFile({ path: p, text: "", binary: true, size: 0 });
    const r = await api<{ path: string; text: string; binary: boolean; size: number }>(`/api/workspace?action=read&path=${encodeURIComponent(p)}`);
    setFile(r);
    setDraft(r.text);
  };
  const cur = file?.path ?? "";
  const dir = cur.includes("/") ? cur.slice(0, cur.lastIndexOf("/")) : "";
  const mk = async (isDir: boolean) => {
    const name = prompt(isDir ? "New folder name" : "New file name (e.g. src/app.py)", "");
    if (!name) return;
    const p = (dir && !name.includes("/") ? dir + "/" : "") + name;
    await api("/api/workspace", { json: isDir ? { action: "mkdir", path: p } : { action: "write", path: p, content: "" } });
    await load();
    if (!isDir) read(p);
  };
  const render = (nodes: Node[], depth = 0): React.ReactNode =>
    nodes.map((n) => (
      <div key={n.path}>
        <div className={cx("group flex cursor-pointer items-center gap-1.5 rounded-lg py-1.5 pr-1 text-[12.5px]", cur === n.path ? "bg-accent/12 text-accent2" : "hover:bg-panel2")} style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => (n.type === "dir" ? setOpen((s) => { const x = new Set(s); if (x.has(n.path)) x.delete(n.path); else x.add(n.path); return x; }) : read(n.path))}>
          {n.type === "dir" ? (open.has(n.path) ? <FolderOpen size={14} className="flex-none text-warn" /> : <Folder size={14} className="flex-none text-warn" />) : <FileIcon size={14} className="flex-none text-faint" />}
          <span className="min-w-0 flex-1 truncate">{n.name}</span>
          {n.type === "file" && <span className="hidden text-[10px] text-faint group-hover:inline">{fmtBytes(n.size ?? 0)}</span>}
          <a href={`/api/workspace/download?path=${encodeURIComponent(n.path)}`} onClick={(e) => e.stopPropagation()} className="hidden text-faint hover:text-fg group-hover:block" title="Download"><Download size={12} /></a>
          <button className="hidden text-faint hover:text-fg group-hover:block" title="Rename / move" onClick={async (e) => { e.stopPropagation(); const to = prompt("Move / rename to", n.path); if (to && to !== n.path) { await api("/api/workspace", { json: { action: "move", from: n.path, to } }); load(); } }}><Pencil size={12} /></button>
          <button className="hidden text-faint hover:text-danger group-hover:block" title="Delete" onClick={async (e) => { e.stopPropagation(); if (confirm(`Delete ${n.path}?`)) { await api("/api/workspace", { json: { action: "delete", path: n.path } }); if (file?.path.startsWith(n.path)) setFile(null); load(); } }}><Trash2 size={12} /></button>
        </div>
        {n.type === "dir" && open.has(n.path) && render(n.children ?? [], depth + 1)}
      </div>
    ));

  return (
    <div className="flex h-[calc(100dvh-230px)] min-h-[420px] gap-0">
      <div className={cx("relative flex-none transition-[width] duration-200", panel ? "w-[280px]" : "w-0")}>
        <div className={cx("card flex h-full flex-col overflow-hidden", !panel && "invisible")}>
          <div className="flex flex-wrap gap-1.5 p-2.5">
            <button className="btn btn-sm" onClick={() => mk(false)}><Plus size={13} /> File</button>
            <button className="btn btn-sm" onClick={() => mk(true)}><FolderPlus size={13} /> Folder</button>
            <button className="btn btn-sm" onClick={() => upRef.current?.click()}><Upload size={13} /></button>
            <button className="btn btn-sm" onClick={load}><RefreshCw size={13} /></button>
            <a className="btn btn-sm" href="/api/workspace/download?path=" title="Download whole workspace as ZIP"><Download size={13} /></a>
            <input ref={upRef} type="file" multiple hidden onChange={async (e) => { const fd = new FormData(); fd.set("dir", dir || "uploads"); [...(e.target.files ?? [])].forEach((f) => fd.append("files", f)); setBusy(true); try { await api("/api/workspace/upload", { method: "POST", body: fd }); toast("Uploaded"); load(); } finally { setBusy(false); e.target.value = ""; } }} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">{busy && <Spinner />}{tree.length ? render(tree) : <Empty title="Workspace is empty" hint="Ask the Agent to build something, upload files, or create a file." />}</div>
          <div className="truncate px-3 py-2 text-[10.5px] text-faint" title={root}>{root}</div>
        </div>
      </div>
      <div className="relative w-0"><PanelToggle side="left" open={panel} onClick={() => setPanel(!panel)} label="file tree" className="absolute -left-[13px] top-4 z-20" /></div>
      <div className="card ml-3 flex min-w-0 flex-1 flex-col overflow-hidden">
        {!file ? <Empty icon={<FileIcon size={20} />} title="Select a file" hint="Open a file from the tree to view or edit it." /> : (
          <>
            <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{file.path}</span>
              <CopyBtn text={draft} label="Copy" />
              <a className="btn btn-sm" href={`/api/workspace/download?path=${encodeURIComponent(file.path)}`}><Download size={13} /> Download</a>
              {!file.binary && <button className="btn btn-primary btn-sm" disabled={draft === file.text} onClick={async () => { await api("/api/workspace", { json: { action: "write", path: file.path, content: draft } }); setFile({ ...file, text: draft }); toast("Saved"); }}><Save size={13} /> Save</button>}
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setFile(null)}><X size={14} /></button>
            </div>
            {IMG.test(file.path) ? <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-panel2 p-4"><img src={`/api/workspace/download?inline=1&path=${encodeURIComponent(file.path)}`} alt={file.path} className="max-h-full max-w-full rounded-lg" /></div>
              : file.binary ? <Empty title="Binary file" hint={`${fmtBytes(file.size)} – download it to open.`} />
              : <textarea spellCheck={false} className="min-h-0 flex-1 resize-none bg-transparent p-4 font-mono text-[12.5px] leading-relaxed outline-none" value={draft} onChange={(e) => setDraft(e.target.value)} />}
          </>
        )}
      </div>
    </div>
  );
}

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
  const quick = ["ls -la", "node -v && npm -v && python3 --version", "npm init -y", "python3 -m venv .venv", "pip install requests", "git init"];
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
              <button className="btn btn-sm" onClick={() => setView(s)}>View <Chevron dir="right" size={13} strokeWidth={2.4} /></button>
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

export { Checkbox, TerminalSquare };
