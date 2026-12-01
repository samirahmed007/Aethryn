"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot, ChevronDown, Code2, Copy, Download, Eye, File as FileIcon, FileCode2, Folder, FolderOpen, FolderTree, Globe,
  Loader2, PanelBottom, Play, Plus, RefreshCw, Rocket, Save, Square, Terminal, Trash2, Upload, Wifi, X, Zap,
} from "lucide-react";
import { CodeViewer, type CodeFile } from "./CodeViewer";
import { Empty, PanelToggle, Spinner, Toggle, cx, useToast } from "./ui";
import { api, copyText, useLocalStorage } from "@/lib/client";
import { findEntry } from "@/lib/entry";

/**
 * The side workspace panel.
 *
 * The same panel the leading AI workspaces use: a file tree on the left, and on the right the
 * code, a live preview, a terminal and a publish button – the four things you actually need
 * while an agent is building something.
 *
 * It follows the conversation it belongs to. In agent mode it shows the sandbox the agent is
 * working in, live. In a normal chat it shows the project the conversation's files were saved
 * into.
 */

export type DockRoot = {
  /** "project" for a saved project, "session" for a chat sandbox. */
  kind: "project" | "session";
  id: string;
  name: string;
};

type TreeNode = { name: string; path: string; type: "dir" | "file"; size?: number; children?: TreeNode[] };

/**
 * A file that is open in the editor.
 *
 * `text` is what is stored, `draft` is what has been typed since the last save. Keeping the
 * two apart means several files can be open at the same time without losing an edit when the
 * user switches to another tab.
 */
type DockFile = { path: string; text: string; size: number; binary?: boolean; draft?: string };

type Tab = "code" | "preview" | "terminal" | "publish";

const IMG = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function WorkspaceDock({
  root,
  open,
  onClose,
  agentMode,
  onSaveFiles,
  onFiled,
  onToast,
}: {
  root: DockRoot | null;
  open: boolean;
  onClose: () => void;
  agentMode?: boolean;
  /** Offered in the footer when the conversation produced files that could be saved. */
  onSaveFiles?: () => void;
  /** Called after a sandbox was filed under a project, so the panel can follow it. */
  onFiled?: (project: { id: string; name: string }) => void;
  onToast?: (m: string, kind?: "ok" | "err" | "info") => void;
}) {
  const toast = useToast();
  // Kept in a memo so the callbacks that use it do not change on every render.
  const say = useMemo(() => onToast ?? ((m: string, k?: "ok" | "err" | "info") => toast(m, k)), [onToast, toast]);
  const [tab, setTab] = useState<Tab>("code");
  const [split, setSplit] = useLocalStorage("aeth.dock.split", true);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [openDirs, setOpenDirs] = useState<Set<string>>(new Set());
  /** Folders the user closed by hand – they stay closed when the tree is refreshed. */
  const closedDirs = useRef<Set<string>>(new Set());
  /** The files that are open in the editor, in the order they were opened. */
  const [tabs, setTabs] = useState<DockFile[]>([]);
  const [activePath, setActivePath] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const apiBase = root ? `/api/${root.kind === "project" ? `projects/${root.id}` : `sessions/${root.id}/files`}` : "";

  const loadTree = useCallback(async () => {
    if (!root) return;
    try {
      if (root.kind === "project") {
        const r = await api<{ tree: TreeNode[] }>(`/api/projects/${root.id}`, { quiet: true });
        setTree(r.tree ?? []);
      } else {
        const r = await api<{ files: { path: string; name: string; size: number }[] }>(`/api/sessions/${root.id}/files`, { quiet: true });
        // A session sandbox is exposed as a flat list – turn it into a simple tree.
        const nodes: TreeNode[] = [];
        for (const f of r.files ?? []) {
          const parts = f.path.split("/");
          let level = nodes;
          let acc = "";
          for (let i = 0; i < parts.length - 1; i++) {
            acc = acc ? `${acc}/${parts[i]}` : parts[i];
            let dir = level.find((n) => n.type === "dir" && n.name === parts[i]);
            if (!dir) {
              dir = { name: parts[i], path: acc, type: "dir", children: [] };
              level.push(dir);
            }
            level = dir.children ?? [];
          }
          level.push({ name: f.name, path: f.path, type: "file", size: f.size });
        }
        setTree(nodes);
      }
    } catch {
      /* the panel stays usable even if the listing fails */
    }
  }, [root]);

  useEffect(() => {
    const t = setTimeout(() => {
      setTabs([]);
      setActivePath("");
      void loadTree();
    }, 0);
    return () => clearTimeout(t);
  }, [loadTree]);

  // Every folder is open unless the user closed it. A file tree that is folded shut looks
  // empty, and the point of the panel is to show what is happening to the project.
  useEffect(() => {
    const dirs = new Set<string>();
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.type !== "dir") continue;
        if (!closedDirs.current.has(n.path)) dirs.add(n.path);
        walk(n.children ?? []);
      }
    };
    walk(tree);
    setOpenDirs(dirs);
  }, [tree]);

  /** The file the editor is showing. Its text is the draft when there is one. */
  const file: CodeFile | null = useMemo(() => {
    const t = tabs.find((x) => x.path === activePath);
    if (!t) return null;
    return { path: t.path, text: t.draft ?? t.text, size: t.size, binary: t.binary, original: t.text };
  }, [tabs, activePath]);

  /** True when the open file holds changes that were not written back yet. */
  const dirty = useMemo(() => tabs.some((t) => t.draft !== undefined && t.draft !== t.text), [tabs]);

  // Keep the tree fresh while the agent is working.
  useEffect(() => {
    if (!open || !agentMode) return;
    const t = setInterval(() => void loadTree(), 2500);
    return () => clearInterval(t);
  }, [open, agentMode, loadTree]);

  const readFile = useCallback(
    async (p: string) => {
      if (!root) return;
      // A file that is already open is simply brought forward – it is not re-read, so an
      // unsaved edit in another tab survives.
      setTabs((ts) => {
        if (ts.some((t) => t.path === p)) return ts;
        return ts;
      });
      const already = tabs.some((t) => t.path === p);
      if (already) {
        setActivePath(p);
        return;
      }
      setLoading(true);
      try {
        if (IMG.test(p)) {
          setTabs((ts) => [...ts.filter((t) => t.path !== p), { path: p, text: "", size: 0, binary: true }]);
          setActivePath(p);
          return;
        }
        const r =
          root.kind === "project"
            ? await api<{ path: string; text: string; size: number; binary: boolean }>(`/api/projects/${root.id}?file=${encodeURIComponent(p)}`, { quiet: true })
            : await api<{ path: string; text: string; size: number; binary: boolean }>(`/api/sessions/${root.id}/files`, {
                method: "POST",
                json: { action: "read", path: p },
                quiet: true,
              });
        const path = r.path ?? p;
        setTabs((ts) => [...ts.filter((t) => t.path !== path), { path, text: r.text ?? "", size: r.size ?? 0, binary: r.binary }]);
        setActivePath(path);
      } catch (e) {
        say((e as Error).message, "err");
      } finally {
        setLoading(false);
      }
    },
    [root, say, tabs],
  );

  const saveFile = useCallback(
    async (path: string, content: string) => {
      if (!root) return;
      setSaving(true);
      try {
        if (root.kind === "project") {
          await api(`/api/projects/${root.id}`, { method: "POST", json: { action: "write", path, content } });
        } else {
          await api(`/api/sessions/${root.id}/files`, { method: "POST", json: { action: "write", path, content } });
        }
        setTabs((ts) => ts.map((t) => (t.path === path ? { ...t, text: content, draft: undefined } : t)));
        say(`Saved ${path}`, "ok");
        void loadTree();
      } catch (e) {
        say((e as Error).message, "err");
      } finally {
        setSaving(false);
      }
    },
    [root, say, loadTree],
  );

  const removePath = useCallback(
    async (p: string) => {
      if (!root || !confirm(`Delete ${p}?`)) return;
      try {
        if (root.kind === "project") await api(`/api/projects/${root.id}`, { method: "POST", json: { action: "delete", path: p } });
        else await api(`/api/sessions/${root.id}/files`, { method: "POST", json: { action: "delete", path: p } });
        setTabs((ts) => ts.filter((t) => t.path !== p));
        setActivePath((a) => (a === p ? "" : a));
        void loadTree();
      } catch (e) {
        say((e as Error).message, "err");
      }
    },
    [root, loadTree, say],
  );

  const newFile = useCallback(async () => {
    if (!root) return;
    const name = prompt("New file name (e.g. src/app.tsx)");
    if (!name) return;
    try {
      if (root.kind === "project") await api(`/api/projects/${root.id}`, { method: "POST", json: { action: "write", path: name, content: "" } });
      else await api(`/api/sessions/${root.id}/files`, { method: "POST", json: { action: "write", path: name, content: "" } });
      await loadTree();
      await readFile(name);
    } catch (e) {
      say((e as Error).message, "err");
    }
  }, [root, loadTree, readFile, say]);

  /**
   * File the sandbox under a project.
   *
   * The files are moved, not copied, so the agent keeps working in the same folder and there
   * is never a second, older copy of the same work.
   */
  const fileUnderProject = useCallback(async () => {
    if (!root) return;
    const name = prompt("File these files under which project?", root.name === "Session sandbox" ? "My project" : root.name);
    if (!name) return;
    setBusy("Filing the files…");
    try {
      const r = await api<{ project: { id: string; name: string }; moved?: number; written?: string[] }>("/api/projects", {
        method: "POST",
        json: { action: "save-files", title: name, sessionId: root.id, files: [] },
      });
      const moved = r.moved ?? 0;
      say(`Filed ${moved || (r.written?.length ?? 0)} file${(moved || (r.written?.length ?? 0)) === 1 ? "" : "s"} under “${r.project.name}”`, "ok");
      onFiled?.(r.project);
    } catch (e) {
      say((e as Error).message, "err");
    } finally {
      setBusy("");
    }
  }, [root, say, onFiled]);

  const upload = useCallback(
    async (files: File[]) => {
      if (!root || !files.length) return;
      setBusy("uploading");
      try {
        const fd = new FormData();
        fd.set("dir", "");
        for (const f of files) fd.append("files", f);
        const target = root.kind === "project" ? `project=${encodeURIComponent(root.id)}` : `session=${encodeURIComponent(root.id)}`;
        await api(`/api/workspace/upload?${target}`, { method: "POST", body: fd });
        await loadTree();
        say(`Uploaded ${files.length} file${files.length > 1 ? "s" : ""}`, "ok");
      } catch (e) {
        say((e as Error).message, "err");
      } finally {
        setBusy("");
      }
    },
    [root, loadTree, say],
  );

  const renderTree = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((n) => (
      <div key={n.path}>
        <div
          className={cx("group flex cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-1 text-[12px]", file?.path === n.path ? "bg-accent/12 text-accent2" : "hover:bg-panel2")}
          style={{ paddingLeft: 8 + depth * 13 }}
          onClick={() =>
            n.type === "dir"
              ? setOpenDirs((s) => {
                  const x = new Set(s);
                  if (x.has(n.path)) {
                    x.delete(n.path);
                    closedDirs.current.add(n.path);
                  } else {
                    x.add(n.path);
                    closedDirs.current.delete(n.path);
                  }
                  return x;
                })
              : void readFile(n.path)
          }
        >
          {n.type === "dir" ? <Folder size={13} className="flex-none text-warn" /> : <FileIcon size={13} className="flex-none text-faint" />}
          <span className="min-w-0 flex-1 truncate">{n.name}</span>
          <button className="hidden text-faint hover:text-danger group-hover:block" title="Delete" onClick={(e) => { e.stopPropagation(); void removePath(n.path); }}><Trash2 size={11} /></button>
        </div>
        {n.type === "dir" && openDirs.has(n.path) && renderTree(n.children ?? [], depth + 1)}
      </div>
    ));

  if (!root) {
    return (
      <div className="relative flex h-full w-[420px] flex-none items-center justify-center border-l border-line bg-bg2">
        <Empty title="No workspace yet" hint="Start a conversation, or save the files an assistant produced, and the panel will fill with them." />
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-none flex-col border-l border-line bg-bg2">
      {/* ------------- top bar ------------- */}
      <div className="flex h-11 flex-none items-center gap-2 border-b border-line px-3">
        <button className="btn btn-ghost btn-icon btn-sm" title="Agent mode" aria-label="Agent mode">
          {agentMode ? <Bot size={14} className="text-accent2" /> : <Code2 size={14} className="text-muted" />}
        </button>
        <button className="btn btn-ghost btn-icon btn-sm" title="Terminal" onClick={() => setTab("terminal")}><Terminal size={14} /></button>
        <button className="btn btn-ghost btn-icon btn-sm" title="Code" onClick={() => setTab("code")}><Code2 size={14} /></button>
        <div className="mx-1 hidden h-4 w-px bg-line sm:block" />
        <div className="hidden min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-panel px-2.5 py-1 font-mono text-[11.5px] text-muted sm:flex">
          <span className="text-faint">{root.kind === "session" ? "~" : "#"}</span>
          <span className="min-w-0 truncate">{root.name}</span>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Toggle small on={split} onChange={setSplit} />
          <button className="btn btn-ghost btn-icon btn-sm" title="Refresh" onClick={() => void loadTree()}><RefreshCw size={14} className={loading ? "animate-spin" : ""} /></button>
          <a className="btn btn-ghost btn-icon btn-sm" title="Download as ZIP" href={`/api/workspace/download?path=&root=${root.kind}:${encodeURIComponent(root.id)}&zip=1`}><Download size={14} /></a>
          <button className="btn btn-ghost btn-icon btn-sm" title="Close the workspace" onClick={onClose}><X size={14} /></button>
        </div>
      </div>

      {/* ------------- body ------------- */}
      <div className="flex min-h-0 flex-1">
        {/* file tree */}
        <div className="flex w-[210px] flex-none flex-col border-r border-line">
          <div className="flex items-center gap-1 px-2 py-1.5">
            <span className="flex-1 text-[10px] font-bold uppercase tracking-[0.14em] text-faint">Files</span>
            <button className="btn btn-ghost btn-icon btn-sm !h-6 !w-6" title="New file" onClick={newFile}><Plus size={12} /></button>
            <button className="btn btn-ghost btn-icon btn-sm !h-6 !w-6" title="Upload" onClick={() => fileRef.current?.click()}><Upload size={12} /></button>
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ""; }} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {busy && <div className="flex items-center gap-2 px-2 py-2 text-[11.5px] text-muted"><Spinner size={11} /> {busy}</div>}
            {tree.length ? renderTree(tree) : <div className="px-2 py-6 text-center text-[11.5px] leading-relaxed text-faint">No files yet.<br />The agent writes here as it works.</div>}
          </div>
        </div>

        {/* right hand side */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* tab bar */}
          <div className="flex h-9 flex-none items-center gap-0.5 border-b border-line px-2">
            {(["code", "preview", "terminal", "publish"] as Tab[]).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={cx("flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-semibold capitalize", tab === t ? "bg-panel2 text-fg" : "text-muted hover:text-fg")}>
                {t === "code" ? <FileCode2 size={12} /> : t === "preview" ? <Eye size={12} /> : t === "terminal" ? <Terminal size={12} /> : <Rocket size={12} />}
                {t}
              </button>
            ))}
            <div className="ml-auto flex items-center gap-1">
              {file && (
                <button className="btn btn-ghost btn-sm !h-6 !px-2 text-[11px]" title="Copy the file" onClick={async () => { await copyText(file.text); say("Copied", "ok"); }}><Copy size={11} /></button>
              )}
            </div>
          </div>

          {/* the files that are open, like the tabs of an editor */}
          {!!tabs.length && (tab === "code" || (split && tab !== "publish")) && (
            <div className="flex flex-none items-stretch gap-px overflow-x-auto border-b border-line bg-bg2 pl-1">
              {tabs.map((t) => {
                const isActive = t.path === activePath;
                const changed = t.draft !== undefined && t.draft !== t.text;
                return (
                  <div
                    key={t.path}
                    onClick={() => setActivePath(t.path)}
                    title={t.path}
                    className={cx(
                      "group flex max-w-[190px] cursor-pointer items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[11.5px]",
                      isActive ? "border-accent2 bg-panel2 text-fg" : "border-transparent text-muted hover:bg-panel2/60 hover:text-fg",
                    )}
                  >
                    {t.binary ? <FileIcon size={11} className="flex-none text-faint" /> : <FileCode2 size={11} className="flex-none text-faint" />}
                    <span className="min-w-0 flex-1 truncate">{t.path.split("/").pop()}</span>
                    {changed && <span className="h-1.5 w-1.5 flex-none rounded-full bg-warn" title="Unsaved changes" />}
                    <button
                      className="flex-none rounded p-0.5 text-faint opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                      title="Close the file"
                      onClick={(e) => {
                        e.stopPropagation();
                        setTabs((ts) => ts.filter((x) => x.path !== t.path));
                        setActivePath((a) => (a === t.path ? "" : a));
                      }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* content */}
          <div className="flex min-h-0 flex-1 flex-col">
            {(tab === "code" || (split && tab === "preview")) && (
              <div className={cx("min-h-0 flex-1", split ? "h-1/2" : "flex-1")}>
                <CodeViewer
                  file={file}
                  saving={saving}
                  onSave={saveFile}
                  onChange={(path, text) => setTabs((ts) => ts.map((t) => (t.path === path ? { ...t, draft: text } : t)))}
                  onRevert={() => file && setTabs((ts) => ts.map((t) => (t.path === file.path ? { ...t, draft: undefined } : t)))}
                />
              </div>
            )}
            {(tab === "preview" || (split && tab === "code")) && (
              <div className={cx("min-h-0 flex-1", split ? "h-1/2 border-t border-line" : "flex-1")}>
                <PreviewPane root={root} onToast={say} />
              </div>
            )}
            {tab === "terminal" && <TerminalPane root={root} onToast={say} />}
            {tab === "publish" && <PublishPane root={root} onToast={say} />}
          </div>
        </div>
      </div>

      {/* ------------- bottom bar ------------- */}
      <div className="flex h-11 flex-none items-center gap-2 border-t border-line px-3">
        <div className="flex items-center gap-1">
          <span className={cx("rounded-md px-2 py-1 text-[11px] font-semibold", agentMode ? "bg-accent/15 text-accent2" : "bg-panel2 text-muted")}>
            {agentMode ? "Agent" : "Chat"}
          </span>
          {root.kind === "session" && <span className="rounded-md bg-panel2 px-2 py-1 text-[11px] font-semibold text-muted">Sandbox</span>}
        </div>
        {root.kind === "session" ? (
          <button className="btn btn-sm !h-7" title="Move the files of this sandbox into a project" onClick={() => void fileUnderProject()} disabled={busy !== ""}>
            <FolderTree size={12} /> File under a project
          </button>
        ) : onSaveFiles ? (
          <button className="btn btn-sm !h-7" title="Save the files from this conversation into the workspace" onClick={onSaveFiles}><Save size={12} /> Save files</button>
        ) : null}
        <div className="ml-auto flex items-center gap-1.5">
          <button className="btn btn-ghost btn-icon btn-sm" title="Refresh the file tree" onClick={() => void loadTree()}><RefreshCw size={13} /></button>
          <a className="btn btn-sm !h-7" href={`/api/workspace/download?path=&root=${root.kind}:${encodeURIComponent(root.id)}&zip=1`}><Download size={12} /> Download</a>
          <button className="btn btn-primary btn-sm !h-7 !bg-fg !text-bg" onClick={() => { setTab("publish"); say("Choose a target and publish", "info"); }}><Rocket size={12} /> Publish</button>
        </div>
      </div>
      {dirty && <div className="absolute bottom-11 left-0 right-0 z-20 flex items-center justify-center gap-2 bg-warn/90 px-3 py-1 text-[11.5px] font-semibold text-black">Unsaved changes in {file?.path}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                  preview                                     */
/* -------------------------------------------------------------------------- */

function PreviewPane({ root, onToast }: { root: DockRoot; onToast: (m: string, k?: "ok" | "err" | "info") => void }) {
  const [entry, setEntry] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const [building, setBuilding] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const r: { tree?: TreeNode[]; files?: { path: string }[] } =
          root.kind === "project"
            ? await api<{ tree: TreeNode[] }>(`/api/projects/${root.id}`, { quiet: true })
            : await api<{ files: { path: string }[] }>(`/api/sessions/${root.id}/files`, { quiet: true });
        if (dead) return;
        const paths = root.kind === "project"
          ? flatten(r.tree ?? []).map((n) => n.path)
          : (r.files ?? []).map((f) => f.path);
        const found = findEntry(paths);
        setEntry(found ?? "");
      } catch {
        setEntry("");
      }
    })();
    return () => {
      dead = true;
    };
  }, [root, nonce]);

  const url = entry ? `/api/preview/${root.kind}/${encodeURIComponent(root.id)}/${entry.split("/").map(encodeURIComponent).join("/")}?t=${nonce}` : "";

  const build = async () => {
    setBuilding(true);
    try {
      const r = await api<{ ok: boolean; command: string | null; entry?: string; message: string }>("/api/workspace/build", {
        method: "POST",
        json: { kind: root.kind, id: root.id },
      });
      onToast(r.message ?? "Build finished", r.ok ? "ok" : "err");
      setNonce((n) => n + 1);
    } catch (e) {
      onToast((e as Error).message, "err");
    } finally {
      setBuilding(false);
    }
  };

  if (!entry) {
    return (
      <div className="grid h-full place-items-center bg-white/[0.02] text-center">
        <div>
          <div className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-panel2 text-faint">
            {building ? <Loader2 size={22} className="animate-spin" /> : <Globe size={22} />}
          </div>
          <div className="text-[13.5px] font-semibold">{building ? "Building…" : "No preview yet"}</div>
          <div className="mx-auto mt-1 max-w-[260px] text-[12px] leading-relaxed text-muted">
            {building ? "The preview will appear when the agent is done working." : "Ask the agent to build a page, and the preview opens here as soon as an HTML file exists."}
          </div>
          <button className="btn btn-sm mt-3" disabled={building} onClick={build}><Play size={12} /> Run the build</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      {/* The address bar of the preview – it shows what is really being served. */}
      <div className="flex h-9 flex-none items-center gap-2 border-b border-line bg-bg2 px-2.5">
        <div className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-lg bg-panel px-2.5">
          <Globe size={11} className="flex-none text-faint" />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={url}>{entry}</span>
          <button
            className="flex-none text-faint transition-colors hover:text-fg"
            title="Copy the preview address"
            onClick={async () => {
              await copyText(window.location.origin + url.split("?")[0]);
              onToast("Copied the preview address", "ok");
            }}
          >
            <Copy size={11} />
          </button>
        </div>
        <button className="btn btn-ghost btn-icon btn-sm !h-7 !w-7" title="Reload the preview" onClick={() => setNonce((n) => n + 1)}><RefreshCw size={12} /></button>
        <button className="btn btn-ghost btn-icon btn-sm !h-7 !w-7" title="Open in a new tab" onClick={() => window.open(url, "_blank")}><Square size={12} /></button>
      </div>
      <iframe
        ref={frameRef}
        title="Preview"
        src={url}
        onLoad={() => setLoading(false)}
        sandbox="allow-scripts allow-forms allow-modals allow-popups allow-same-origin"
        className="min-h-0 flex-1 border-0 bg-white"
      />
      {loading && <div className="absolute inset-0 grid place-items-center bg-bg2/60"><Spinner size={18} /></div>}
    </div>
  );
}

function flatten(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    out.push(n);
    if (n.children) flatten(n.children, out);
  }
  return out;
}



/* -------------------------------------------------------------------------- */
/*                                 terminal                                     */
/* -------------------------------------------------------------------------- */

function TerminalPane({ root, onToast }: { root: DockRoot; onToast: (m: string, k?: "ok" | "err" | "info") => void }) {
  const [out, setOut] = useState("");
  const [cmd, setCmd] = useState("");
  const [running, setRunning] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  const ac = useRef<AbortController | null>(null);

  const isSession = root.kind === "session";

  const load = useCallback(async () => {
    if (!isSession) return;
    try {
      const r = await api<{ log: string }>(`/api/sessions/${root.id}/terminal`, { quiet: true });
      setOut(r.log ?? "");
    } catch {
      /* ignore */
    }
  }, [isSession, root.id]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    if (!isSession) return () => clearTimeout(first);
    const t = setInterval(() => void load(), 2000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load, isSession]);

  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [out]);

  const run = async () => {
    const c = cmd.trim();
    if (!c || running) return;
    setRunning(true);
    setCmd("");
    if (isSession) {
      ac.current = new AbortController();
      try {
        const res = await fetch(`/api/sessions/${root.id}/terminal`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ command: c }),
          signal: ac.current.signal,
        });
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          setOut((o) => o + dec.decode(value, { stream: true }));
        }
      } catch (e) {
        if ((e as Error).name !== "AbortError") onToast((e as Error).message, "err");
      } finally {
        setRunning(false);
        ac.current = null;
      }
    } else {
      onToast("The terminal is available while the agent is working in a chat sandbox.", "info");
    }
  };

  if (!isSession) {
    return (
      <Empty
        icon={<Terminal size={20} />}
        title="The terminal follows the agent"
        hint="Switch a conversation to agent mode and every command it runs is streamed here, with the same output you would see locally."
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#05080c]">
      <div className="flex h-8 flex-none items-center gap-2 border-b border-white/5 px-2.5">
        <Terminal size={12} className="text-emerald-400" />
        <span className="flex-1 text-[11px] font-semibold uppercase tracking-wider text-faint">Session terminal</span>
        <button className="btn btn-ghost btn-sm !h-6 !px-2 text-[11px]" onClick={() => setOut("")}>Clear</button>
      </div>
      <pre ref={box} className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-relaxed text-emerald-100/90">
        {out || "The agent's commands will appear here as it works."}
        {running && <span className="animate-pulse">▌</span>}
      </pre>
      <div className="flex flex-none gap-2 border-t border-white/5 p-2">
        <span className="font-mono text-[13px] text-emerald-400">$</span>
        <input
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void run(); }}
          placeholder="Run a command in the session folder…"
          className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-emerald-100 outline-none placeholder:text-emerald-100/30"
        />
        {running ? (
          <button className="btn btn-danger btn-sm" onClick={() => { ac.current?.abort(); setRunning(false); }}><Square size={12} /> Stop</button>
        ) : (
          <button className="btn btn-primary btn-sm" onClick={run}><Play size={12} /> Run</button>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                  publish                                    */
/* -------------------------------------------------------------------------- */

type PublishTarget = { id: string; label: string; hint: string; needsCli: string };
type PublishState = { ok: boolean; target: string; url?: string | null; message?: string; output?: string; command?: string; exitCode?: number; file?: string; download?: string; size?: number };

function PublishPane({ root, onToast }: { root: DockRoot; onToast: (m: string, k?: "ok" | "err" | "info") => void }) {
  const [targets, setTargets] = useState<PublishTarget[]>([]);
  const [available, setAvailable] = useState<Record<string, boolean>>({});
  const [target, setTarget] = useState("static");
  const [state, setState] = useState<PublishState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ targets: PublishTarget[]; available: Record<string, boolean> }>("/api/workspace/publish", { quiet: true })
      .then((r) => {
        setTargets(r.targets ?? []);
        setAvailable(r.available ?? {});
      })
      .catch(() => {});
  }, []);

  const publish = async () => {
    setBusy(true);
    setState(null);
    try {
      const r = await api<PublishState>("/api/workspace/publish", {
        method: "POST",
        json: { kind: root.kind, id: root.id, target },
      });
      setState(r);
      onToast(r.message ?? (r.ok ? "Published" : "Publishing failed"), r.ok ? "ok" : "err");
    } catch (e) {
      onToast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full min-h-0 overflow-y-auto p-4">
      <div className="mb-3 flex items-center gap-2">
        <Rocket size={16} className="text-accent2" />
        <span className="text-[14px] font-semibold">Publish</span>
        <span className="text-[12px] text-muted">Take this project live</span>
      </div>

      <div className="grid gap-2">
        {targets.map((t) => {
          const ok = available[t.id];
          const active = target === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setTarget(t.id)}
              className={cx("flex items-start gap-3 rounded-xl border p-3 text-left transition", active ? "border-accent/60 bg-accent/10" : "border-line hover:border-line2")}
            >
              <span className={cx("mt-0.5 grid h-4 w-4 flex-none place-items-center rounded-full border", active ? "border-accent bg-accent" : "border-line2")}>
                {active && <span className="h-1.5 w-1.5 rounded-full bg-bg" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{t.label}</span>
                  {t.id !== "static" && (
                    <span className={cx("badge", ok ? "badge-green" : "badge-amber")}>{ok ? "ready" : "not installed"}</span>
                  )}
                </span>
                <span className="mt-0.5 block text-[11.5px] leading-snug text-muted">{t.hint}</span>
                {t.id !== "static" && !ok && (
                  <span className="mt-1 block text-[11px] text-warn">
                    Install <code className="font-mono">{t.needsCli}</code> and sign in on this machine first.
                  </span>
                )}
              </span>
            </button>
          );
        })}
        {!targets.length && <div className="flex items-center gap-2 text-[12px] text-muted"><Spinner size={13} /> Checking what is installed…</div>}
      </div>

      <button className="btn btn-primary mt-3 w-full" disabled={busy || !targets.length} onClick={publish}>
        {busy ? <><Loader2 size={14} className="animate-spin" /> Publishing…</> : <><Rocket size={14} /> Publish</>}
      </button>

      {state?.url && (
        <div className="mt-3 rounded-xl border border-accent/40 bg-accent/10 p-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-accent2">Live address</div>
          <a className="mt-1 block break-all font-mono text-[12.5px] underline" href={state.url} target="_blank" rel="noreferrer">{state.url}</a>
          <button
            className="btn btn-sm mt-2"
            onClick={async () => {
              await copyText(state.url!);
              onToast("Link copied", "ok");
            }}
          >
            <Copy size={12} /> Copy link
          </button>
        </div>
      )}

      {state?.message && !state.url && (
        <div className={cx("mt-3 rounded-xl border p-3 text-[12.5px] leading-relaxed", state.ok ? "border-accent/40 bg-accent/10 text-accent2" : "border-danger/40 bg-danger/10 text-danger")}>{state.message}</div>
      )}

      {state?.download && (
        <div className="mt-3 rounded-xl border border-line bg-panel2 p-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-faint">Bundle</div>
          <div className="mt-1 text-[12.5px] text-muted">
            <code className="font-mono text-fg">{state.file}</code>{" "}
            {state.size ? `· ${(state.size / 1024).toFixed(1)} kB` : ""}
          </div>
          <a className="btn btn-sm mt-2" href={state.download} download>
            <Download size={12} /> Download
          </a>
        </div>
      )}

      {state?.command && (
        <div className="mt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-faint">Command</div>
          <code className="mt-1 block rounded-lg bg-panel2 p-2.5 font-mono text-[11.5px] text-muted">{state.command}</code>
        </div>
      )}

      {state?.output && (
        <div className="mt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-faint">Output</div>
          <pre className="mt-1 max-h-72 overflow-auto rounded-lg bg-[#05080c] p-2.5 font-mono text-[11px] leading-relaxed text-emerald-100/80">{state.output}</pre>
        </div>
      )}
    </div>
  );
}
