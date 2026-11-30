import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { runInRoot, runInRootKind, currentRoot, safe, tree, mkdir, removePath, relOf, type TreeNode } from "./workspace";
import { getStore, fsDirFor, cleanRel, storeInDatabase, workspaceIsDurable, buildTree } from "./ws-store";
import { diffLines, applyEdits, applyUnifiedDiff, type Edit } from "./patch";

/**
 * Per-chat-session workspaces.
 *
 * Every Playground conversation owns a directory under `<workspace>/sessions/<sessionId>`.
 * The agent runs inside that directory, so files it writes, commands it runs and projects it
 * builds belong to that conversation and cannot leak into another one.
 *
 * On a serverless platform the deployment directory is read-only and every route runs in its
 * own instance, so the files of a session are kept in the database instead. There they survive
 * for good rather than only for the lifetime of one instance.
 */

/** The directory the session folders live in on disk. */
export function sessionsRoot(): string {
  return fsDirFor("session:_");
}

/** The directory the session folders actually live in. */
export const SESSIONS_DIR = sessionsRoot();

/**
 * True when the session workspaces survive only for the lifetime of the process.
 *
 * A serverless deployment keeps them in the database, so they survive there. Only a
 * self-hosted install whose workspace folder is read-only falls back to temporary storage.
 */
export function sessionsAreEphemeral(): boolean {
  return !workspaceIsDurable();
}

/** Sanitise a session identifier so it can never escape the sessions directory. */
export function sessionKey(sessionId: string): string {
  const raw = String(sessionId ?? "").trim();
  if (!raw) throw new Error("A session id is required.");
  const safeKey = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeKey) throw new Error("Invalid session id.");
  if (safeKey.length > 96) throw new Error("Invalid session id.");
  return safeKey;
}

/** The key a session's files are stored under. */
export function sessionRootKey(sessionId: string): string {
  return `session:${sessionKey(sessionId)}`;
}

export function sessionRoot(sessionId: string): string {
  const dir = fsDirFor(sessionRootKey(sessionId));
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* the database store does not need a directory */
  }
  return dir;
}

export function sessionExists(sessionId: string): boolean {
  return true;
}

/** Run `fn` with the workspace rooted at the session directory. */
export function inSession<T>(sessionId: string, fn: () => T): T {
  return runInRoot(sessionRoot(sessionId), fn);
}

/* -------------------------------------------------------------------------- */
/*                              file listing                                   */
/* -------------------------------------------------------------------------- */

export type SessionFile = {
  path: string;
  name: string;
  size: number;
  mtime: number;
  kind: "code" | "doc" | "image" | "other";
};

const CODE_EXT = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "vue", "svelte", "astro",
]);
const DOC_EXT = new Set(["md", "mdx", "txt", "rst", "json", "yaml", "yml", "toml", "ini", "cfg", "env", "csv", "tsv", "xml", "html", "css", "less", "scss"]);
const IMG_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "ico", "bmp"]);

export function classifyFile(name: string): SessionFile["kind"] {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (CODE_EXT.has(ext)) return "code";
  if (DOC_EXT.has(ext)) return "doc";
  if (IMG_EXT.has(ext)) return "image";
  return "other";
}

/** Flat list of every file in the session workspace. */
export async function listSessionFiles(sessionId: string, limit = 500): Promise<SessionFile[]> {
  const entries = await getStore().list(sessionRootKey(sessionId));
  return entries
    .filter((e) => !e.isDir && !e.path.startsWith(".aethryn/"))
    .map((e) => ({
      path: e.path,
      name: e.path.split("/").pop() ?? e.path,
      size: e.size,
      mtime: e.mtime,
      kind: classifyFile(e.path.split("/").pop() ?? ""),
    }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit);
}

/** The file tree of a session workspace. */
export async function sessionTree(sessionId: string): Promise<TreeNode[]> {
  const entries = await getStore().list(sessionRootKey(sessionId));
  return buildTree(entries);
}

/** Read one file from the session workspace. */
export async function readSessionFile(sessionId: string, rel: string): Promise<{ text: string; size: number; binary: boolean }> {
  const buf = await getStore().read(sessionRootKey(sessionId), cleanRel(rel));
  if (!buf) throw new Error(`'${rel}' does not exist.`);
  const binary = buf.subarray(0, 4000).includes(0);
  return { text: binary ? "" : buf.toString("utf8"), size: buf.length, binary };
}

/** Write a file straight into the session workspace (no approval needed). */
export async function saveSessionFile(sessionId: string, rel: string, content: string, append = false): Promise<number> {
  const clean = cleanRel(rel);
  if (!clean) throw new Error("A file path is required.");
  return getStore().write(sessionRootKey(sessionId), clean, content, append);
}

/* -------------------------------------------------------------------------- */
/*                             pending patches                                 */
/* -------------------------------------------------------------------------- */

export type PatchKind = "create" | "update" | "delete";

export type PendingPatch = {
  id: string;
  sessionId: string;
  path: string;
  kind: PatchKind;
  title: string;
  reason: string;
  /** Unified diff of the change, for the approval prompt. */
  diff: string;
  added: number;
  removed: number;
  createdAt: number;
  status: "pending" | "applied" | "rejected";
  /** The resulting content, kept until the patch is applied. */
  next?: string;
  previous?: string;
  /**
   * Where the change belongs.
   *
   * The agent may work in the chat sandbox or, when local access is switched on, in a folder
   * on the machine. Keeping the absolute target means an approved patch always lands in the
   * same place, even if the root changed in between.
   */
  abs?: string;
  /** The session the patch targets – a chat sandbox or a project. */
  rootKey?: string;
};

/* The patches are small JSON records; they live in the workspace store next to the session. */
function patchKey(sessionId: string): string {
  return `patch:${sessionKey(sessionId)}`;
}

function patchPath(id: string): string {
  return `${id}.json`;
}

export async function savePatch(p: PendingPatch): Promise<PendingPatch> {
  try {
    await getStore().write(patchKey(p.sessionId), patchPath(p.id), JSON.stringify(p));
  } catch {
    /* the proposal is remembered in memory even when the write fails */
  }
  memoryPatches.set(`${sessionKey(p.sessionId)}:${p.id}`, p);
  return p;
}

const memoryPatches = new Map<string, PendingPatch>();

export async function listPatches(sessionId: string): Promise<PendingPatch[]> {
  const out: PendingPatch[] = [];
  try {
    const entries = await getStore().list(patchKey(sessionId));
    for (const e of entries) {
      if (e.isDir || !e.path.endsWith(".json")) continue;
      const buf = await getStore().read(patchKey(sessionId), e.path);
      if (!buf) continue;
      try {
        out.push(JSON.parse(buf.toString("utf8")));
      } catch {
        /* a corrupt patch record is ignored rather than breaking the whole list */
      }
    }
  } catch {
    /* no patch folder yet */
  }
  for (const p of memoryPatches.values()) if (p.sessionId === sessionKey(sessionId)) out.push(p);
  const seen = new Set<string>();
  return out
    .filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getPatch(sessionId: string, id: string): Promise<PendingPatch | null> {
  const mem = memoryPatches.get(`${sessionKey(sessionId)}:${id}`);
  if (mem) return mem;
  try {
    const buf = await getStore().read(patchKey(sessionId), patchPath(id));
    if (!buf) return null;
    return JSON.parse(buf.toString("utf8")) as PendingPatch;
  } catch {
    return null;
  }
}

export async function setPatchStatus(sessionId: string, id: string, status: PendingPatch["status"]): Promise<PendingPatch | null> {
  const p = await getPatch(sessionId, id);
  if (!p) return null;
  p.status = status;
  await savePatch(p);
  return p;
}

/* -------------------------------------------------------------------------- */
/*                              propose / apply                                */
/* -------------------------------------------------------------------------- */

export type ProposeResult = {
  patch: PendingPatch;
  /** The content that would result from applying the patch. */
  preview: string;
};

/**
 * Propose a change to a file.
 *
 * Nothing is written until the change is approved – the caller receives a diff and applies
 * the patch later through `applyPatch()`.
 */
export async function proposePatch(
  sessionId: string,
  input: {
    path: string;
    reason?: string;
    edits?: Edit[];
    diff?: string;
    content?: string;
    kind?: PatchKind;
  },
  opts: { root?: string; kind?: "session" | "local" | "project"; rootKey?: string } = {},
): Promise<ProposeResult> {
  const rel = cleanRel(input.path);
  if (!rel) throw new Error("A file path is required.");

  // The agent may be working in the chat sandbox, in a project, or in a folder on the machine.
  // Each has its own file store, so the proposal is made against the same place the change
  // will be applied to.
  const rootKind = opts.kind ?? "session";
  const rootKey = opts.rootKey || sessionRootKey(sessionId);
  const useStore = rootKind !== "local";

  let previous = "";
  let exists = false;
  if (useStore) {
    const buf = await getStore().read(rootKey, rel);
    if (buf) {
      if (buf.subarray(0, 4000).includes(0)) throw new Error(`'${rel}' is a binary file and cannot be patched.`);
      previous = buf.toString("utf8");
      exists = true;
    }
  } else {
    const abs = safe(rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const r = fs.readFileSync(abs, "utf8");
      previous = r;
      exists = true;
    }
  }

  let next: string;
  let diff: string;

  if (typeof input.diff === "string" && input.diff.trim()) {
    next = applyUnifiedDiff(previous, input.diff);
    diff = normaliseDiff(input.diff);
  } else if (Array.isArray(input.edits) && input.edits.length) {
    const r = applyEdits(previous, input.edits);
    if (!r.ok) throw new Error(r.error ?? "The patch did not apply.");
    next = r.content;
    diff = diffLines(previous, next, rel);
  } else if (typeof input.content === "string") {
    next = input.content;
    diff = diffLines(previous, next, rel);
  } else {
    throw new Error("Nothing to patch – provide edits, a diff or new content.");
  }

  if (next === previous) throw new Error("The patch would not change anything.");

  const kind: PatchKind = input.kind ?? (!exists ? "create" : "update");
  const stat = countChanges(diff);

  const patch: PendingPatch = {
    id: crypto.randomUUID(),
    sessionId: sessionKey(sessionId),
    path: rel,
    kind,
    title: kind === "create" ? `Create ${rel}` : kind === "delete" ? `Delete ${rel}` : `Update ${rel}`,
    reason: input.reason ?? "",
    diff,
    added: stat.added,
    removed: stat.removed,
    createdAt: Date.now(),
    status: "pending",
    next,
    previous,
    abs: useStore ? undefined : safe(rel),
    rootKey,
  };
  memoryPatches.set(`${sessionKey(sessionId)}:${patch.id}`, patch);
  await savePatch(patch);
  return { patch, preview: next };
}

function normaliseDiff(d: string): string {
  return d.replace(/\r\n/g, "\n").split("\n").join("\n");
}

export function countChanges(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+") && !l.startsWith("+++")) added++;
    else if (l.startsWith("-") && !l.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** Apply an approved patch. */
export async function applyPatch(sessionId: string, id: string): Promise<{ ok: boolean; path: string; message: string }> {
  const p = await getPatch(sessionId, id);
  if (!p) return { ok: false, path: "", message: "That patch no longer exists." };
  if (p.status === "applied") return { ok: true, path: p.path, message: "Already applied." };
  if (p.status === "rejected") return { ok: false, path: p.path, message: "That patch was rejected." };
  try {
    if (p.abs) {
      // A local folder – the absolute path decides where it lands.
      if (p.kind === "delete") fs.rmSync(p.abs, { force: true, recursive: true });
      else {
        fs.mkdirSync(path.dirname(p.abs), { recursive: true });
        fs.writeFileSync(p.abs, p.next ?? "");
      }
    } else {
      const key = p.rootKey ?? sessionRootKey(sessionId);
      if (p.kind === "delete") await getStore().remove(key, p.path);
      else await getStore().write(key, p.path, p.next ?? "");
    }
    await setPatchStatus(sessionId, id, "applied");
    return { ok: true, path: p.path, message: `${p.title} applied.` };
  } catch (e) {
    return { ok: false, path: p.path, message: (e as Error).message };
  }
}

/** Discard a pending patch. */
export async function rejectPatch(sessionId: string, id: string): Promise<{ ok: boolean; message: string }> {
  const p = await setPatchStatus(sessionId, id, "rejected");
  if (!p) return { ok: false, message: "That patch no longer exists." };
  return { ok: true, message: "Patch discarded." };
}

/** Remove every session workspace except the ones listed in `keep`. */
export function pruneSessions(keep: string[] = [], maxAgeMs = 1000 * 60 * 60 * 24 * 14) {
  const base = sessionsRoot();
  const keepSet = new Set(keep.map((k) => sessionKey(k)));
  let removed = 0;
  const now = Date.now();
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(base);
  } catch {
    return 0;
  }
  for (const d of ids) {
    if (keepSet.has(d)) continue;
    const abs = path.join(base, d);
    try {
      const st = fs.statSync(abs);
      if (!st.isDirectory()) continue;
      if (now - st.mtimeMs < maxAgeMs) continue;
      fs.rmSync(abs, { recursive: true, force: true });
      removed++;
    } catch {
      /* ignore */
    }
  }
  return removed;
}

export { currentRoot, relOf };
