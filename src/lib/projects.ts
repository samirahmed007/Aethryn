import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  PROJECTS_DIR,
  MEDIA_WORKSPACE_DIR,
  SESSIONS_DIR,
  WS_ROOT,
  isEphemeral,
  writeProjectMeta,
  type ProjectMeta,
} from "./roots";
import { runInRoot, safe, writeFile, readText, tree, mkdir, removePath, relOf, type TreeNode } from "./workspace";

/**
 * Projects.
 *
 * A project is a named folder that holds real work – source code, documents, assets. The
 * Workspace page lists them, the Playground binds one to a chat, and the side panel browses,
 * edits, previews and publishes them.
 *
 *   projects/<id>/   a saved project
 *   sessions/<id>/   the working sandbox of one chat
 *   media/<id>/      a Media Studio collection
 */

export type ProjectKind = "chat" | "manual" | "media";

export type Project = {
  id: string;
  name: string;
  kind: ProjectKind;
  description?: string;
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
  /** Number of files, excluding the metadata file and ignored directories. */
  files: number;
  /** Total size in bytes. */
  size: number;
  /** Absolute path on disk. */
  path: string;
};

const META = ".aethryn.json";
const IGNORED_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", ".next", ".cache", ".turbo", "dist", ".aethryn"]);

/* -------------------------------------------------------------------------- */
/*                                  naming                                     */
/* -------------------------------------------------------------------------- */

/** Turn a chat title into a safe, readable folder name. */
export function slugify(text: string, fallback = "untitled"): string {
  const base = String(text ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return base || fallback;
}

function dirFor(id: string, kind: ProjectKind): string {
  const base = kind === "media" ? MEDIA_WORKSPACE_DIR() : PROJECTS_DIR();
  const dir = path.join(base, id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** The directory a project id lives in, without creating it. */
export function projectDir(id: string, kind: ProjectKind = "chat"): string {
  const base = kind === "media" ? MEDIA_WORKSPACE_DIR() : PROJECTS_DIR();
  return path.join(base, id);
}

function readMeta(dir: string): ProjectMeta | null {
  try {
    const raw = fs.readFileSync(path.join(dir, META), "utf8");
    const meta = JSON.parse(raw) as ProjectMeta;
    if (!meta.id) return null;
    return meta;
  } catch {
    return null;
  }
}

function idExists(id: string, kind: ProjectKind): boolean {
  return fs.existsSync(path.join(kind === "media" ? MEDIA_WORKSPACE_DIR() : PROJECTS_DIR(), id));
}

/** A folder name that is not taken yet. */
export function uniqueId(base: string, kind: ProjectKind = "chat"): string {
  const id = slugify(base);
  if (!idExists(id, kind)) return id;
  for (let i = 2; i < 200; i++) {
    const candidate = `${id}-${i}`;
    if (!idExists(candidate, kind)) return candidate;
  }
  return `${id}-${crypto.randomUUID().slice(0, 6)}`;
}

/* -------------------------------------------------------------------------- */
/*                              create / read                                  */
/* -------------------------------------------------------------------------- */

/** Get the project for a chat session, creating it the first time it is needed. */
export function projectForSession(sessionId: string, title?: string): Project {
  const cleaned = String(sessionId ?? "").replace(/[^a-zA-Z0-9_-]/g, "");
  const id = cleaned ? `chat-${slugify(cleaned).slice(0, 40)}` : uniqueId(title ?? "chat");
  const dir = dirFor(id, "chat");
  const existing = readMeta(dir);
  if (existing) return withStats(existing, dir);

  const meta: ProjectMeta = {
    id,
    name: title?.trim() || "Untitled chat",
    kind: "chat",
    sessionId: cleaned || undefined,
    description: "Files produced in this conversation.",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  writeProjectMeta(dir, meta);
  return withStats(meta, dir);
}

export function createProject(input: { name: string; kind?: ProjectKind; description?: string; sessionId?: string }): Project {
  const kind = input.kind ?? "manual";
  const id = uniqueId(input.name, kind);
  const dir = dirFor(id, kind);
  const meta: ProjectMeta = {
    id,
    name: input.name.trim() || "Untitled project",
    kind,
    description: input.description,
    sessionId: input.sessionId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  writeProjectMeta(dir, meta);
  return withStats(meta, dir);
}

/** Every project and media collection, newest activity first. */
export function listProjects(kind?: ProjectKind): Project[] {
  const out: Project[] = [];
  const scan = (base: string, k: ProjectKind) => {
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(base);
    } catch {
      return;
    }
    for (const id of dirs) {
      const dir = path.join(base, id);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      const stored = readMeta(dir);
      const meta: ProjectMeta = stored ?? { id, name: id, kind: k, createdAt: 0, updatedAt: 0 };
      out.push(withStats(meta, dir));
    }
  };
  scan(PROJECTS_DIR(), "chat");
  scan(MEDIA_WORKSPACE_DIR(), "media");
  const filtered = kind ? out.filter((p) => p.kind === kind) : out;
  return filtered.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

export function getProject(id: string): Project | null {
  const clean = slugify(id, "");
  if (!clean) return null;
  for (const kind of ["chat", "media"] as const) {
    const dir = path.join(kind === "media" ? MEDIA_WORKSPACE_DIR() : PROJECTS_DIR(), clean);
    if (!fs.existsSync(dir)) continue;
    const meta = readMeta(dir);
    if (!meta) return null;
    return withStats(meta, dir);
  }
  return null;
}

export function renameProject(id: string, name: string): Project | null {
  const p = getProject(id);
  if (!p) return null;
  const dir = p.path;
  const meta = readMeta(dir);
  if (!meta) return p;
  meta.name = name.trim() || meta.name;
  meta.updatedAt = Date.now();
  writeProjectMeta(dir, meta);
  return withStats(meta, dir);
}

export function deleteProject(id: string): boolean {
  const p = getProject(id);
  if (!p) return false;
  try {
    fs.rmSync(p.path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Record that a project was just used, so the list can be sorted by activity. */
export function touchProject(id: string) {
  const p = getProject(id);
  if (!p) return;
  const dir = p.path;
  const meta = readMeta(dir);
  if (!meta) return;
  meta.updatedAt = Date.now();
  writeProjectMeta(dir, meta);
}

/* -------------------------------------------------------------------------- */
/*                                 files                                       */
/* -------------------------------------------------------------------------- */

function withStats(meta: ProjectMeta, dir: string): Project {
  let files = 0;
  let size = 0;
  let mtime = meta.updatedAt || 0;
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.type === "dir") {
        if (IGNORED_DIRS.has(n.name)) continue;
        walk(n.children ?? []);
      } else {
        if (n.name === META) continue;
        files++;
        size += n.size ?? 0;
      }
    }
  };
  try {
    walk(readTreeUnsafe(dir));
  } catch {
    /* an unreadable folder still counts as a project */
  }
  return {
    id: meta.id,
    name: meta.name,
    kind: meta.kind,
    description: meta.description,
    sessionId: meta.sessionId,
    createdAt: meta.createdAt,
    updatedAt: Math.max(meta.updatedAt, mtime),
    files,
    size,
    path: dir,
  };
}

/** A tree of a directory without the workspace root switching. */
function readTreeUnsafe(dir: string, depth = 6): TreeNode[] {
  const out: TreeNode[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))) {
    if (e.name === META) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const skipped = IGNORED_DIRS.has(e.name);
      out.push({ name: e.name, path: e.name, type: "dir", children: depth > 1 && !skipped ? readTreeUnsafe(p, depth - 1) : [] });
    } else {
      let st: fs.Stats | null = null;
      try {
        st = fs.statSync(p);
      } catch {
        continue;
      }
      out.push({ name: e.name, path: e.name, type: "file", size: st.size, mtime: st.mtimeMs });
    }
  }
  return out;
}

/** Run `fn` with every path resolved against the project folder. */
export function inProject<T>(id: string, fn: () => T): T {
  const p = getProject(id);
  if (!p) throw new Error("That project no longer exists.");
  return runInRoot(p.path, fn);
}

/**
 * The file tree of a project.
 *
 * The metadata file that describes the project is kept out of the way – it is Aethryn's own
 * bookkeeping, not something the user put there.
 */
export function projectTree(id: string): TreeNode[] {
  const p = getProject(id);
  if (!p) return [];
  const strip = (nodes: TreeNode[]): TreeNode[] =>
    nodes
      .filter((n) => n.name !== META)
      .map((n) => (n.type === "dir" ? { ...n, children: strip(n.children ?? []) } : n));
  return strip(runInRoot(p.path, () => tree("", 8)));
}

export function projectFile(id: string, rel: string): { text: string; size: number; binary: boolean; path: string } {
  return inProject(id, () => {
    const clean = rel.replace(/^[/\\]+/, "");
    const r = readText(clean);
    return { ...r, path: clean };
  });
}

export function projectWrite(id: string, rel: string, content: string, append = false): number {
  return inProject(id, () => {
    const clean = rel.replace(/^[/\\]+/, "");
    if (!clean) throw new Error("A file path is required.");
    const dir = path.dirname(clean);
    if (dir && dir !== ".") mkdir(dir);
    return writeFile(clean, content, append);
  });
}

export function projectDelete(id: string, rel: string): void {
  inProject(id, () => {
    removePath(rel.replace(/^[/\\]+/, ""));
  });
}

export function projectMove(id: string, from: string, to: string): void {
  inProject(id, () => {
    const a = safe(from.replace(/^[/\\]+/, ""));
    const b = safe(to.replace(/^[/\\]+/, ""));
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.renameSync(a, b);
  });
}

export function projectMkdir(id: string, rel: string): void {
  inProject(id, () => mkdir(rel.replace(/^[/\\]+/, "")));
}

/**
 * Write a set of files into a project, creating it when needed.
 *
 * This is what "save all files to the workspace" uses – the code an assistant produced in a
 * plain chat becomes a real project on disk.
 */
export function saveFilesToProject(
  name: string,
  files: { path: string; content: string }[],
  opts: { kind?: ProjectKind; sessionId?: string; description?: string } = {},
): { project: Project; written: string[] } {
  const project = createProject({ name, kind: opts.kind ?? "chat", sessionId: opts.sessionId, description: opts.description });
  const written: string[] = [];
  for (const f of files) {
    const rel = String(f.path ?? "").replace(/^[/\\]+/, "").trim();
    if (!rel) continue;
    try {
      projectWrite(project.id, rel, f.content ?? "");
      written.push(rel);
    } catch {
      /* skip a file that cannot be written, keep the rest */
    }
  }
  touchProject(project.id);
  return { project: getProject(project.id) ?? project, written };
}

/* -------------------------------------------------------------------------- */
/*                                  sessions                                   */
/* -------------------------------------------------------------------------- */

export { SESSIONS_DIR };

/** True when the workspace only lives in temporary storage. */
export function workspaceIsEphemeral(): boolean {
  return isEphemeral();
}

export { relOf };
