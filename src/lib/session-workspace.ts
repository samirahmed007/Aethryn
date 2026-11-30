import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WS_ROOT, runInRoot, runInRootKind, currentRoot, safe, writeFile, readText, tree, mkdir, removePath, relOf } from "./workspace";
import { SESSIONS_DIR as SESSIONS_ROOT, isEphemeral } from "./roots";
import { diffLines, applyEdits, applyUnifiedDiff, type Edit } from "./patch";

/**
 * Per-chat-session workspaces.
 *
 * Every Playground conversation owns a directory under `<workspace>/sessions/<sessionId>`.
 * The agent runs inside that directory, so files it writes, commands it runs and projects it
 * builds belong to that conversation and cannot leak into another one.
 *
 * On a serverless platform the deployment directory is read-only, so the sessions fall back
 * to the platform's temporary directory. There they live for the lifetime of the instance
 * rather than forever – a local or self-hosted install keeps them for good.
 */

export const SESSIONS_DIR = SESSIONS_ROOT();

/** The directory the session folders actually live in. */
export function sessionsRoot(): string {
  return SESSIONS_ROOT();
}

/** True when the session workspaces survive only for the lifetime of the process. */
export function sessionsAreEphemeral(): boolean {
  return isEphemeral();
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

export function sessionRoot(sessionId: string): string {
  const root = path.join(sessionsRoot(), sessionKey(sessionId));
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function sessionExists(sessionId: string): boolean {
  try {
    return fs.existsSync(path.join(sessionsRoot(), sessionKey(sessionId)));
  } catch {
    return false;
  }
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
export function listSessionFiles(sessionId: string, limit = 500): SessionFile[] {
  return inSession(sessionId, () => {
    const out: SessionFile[] = [];
    const walk = (nodes: ReturnType<typeof tree>, prefix = "") => {
      for (const n of nodes) {
        if (n.type === "dir") {
          if (["node_modules", ".git", ".next", "__pycache__", ".venv"].includes(n.name)) continue;
          walk(n.children ?? [], n.path);
        } else {
          const abs = safe(n.path);
          let st: fs.Stats;
          try {
            st = fs.statSync(abs);
          } catch {
            continue;
          }
          out.push({ path: n.path, name: n.name, size: st.size, mtime: st.mtimeMs, kind: classifyFile(n.name) });
        }
      }
      void prefix;
    };
    walk(tree("", 8));
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, limit);
  });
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
   * Where the change belongs on disk.
   *
   * The agent may work in the chat sandbox or, when local access is switched on, in a folder
   * on the machine. Keeping the absolute target means an approved patch always lands in the
   * same place, even if the root changed in between.
   */
  abs?: string;
};

function patchFile(sessionId: string, id: string): string {
  return path.join(sessionsRoot(), ".patches", sessionKey(sessionId), `${id}.json`);
}

export function savePatch(p: PendingPatch): PendingPatch {
  const dir = path.join(sessionsRoot(), ".patches", sessionKey(p.sessionId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(patchFile(p.sessionId, p.id), JSON.stringify(p, null, 2));
  return p;
}

export function listPatches(sessionId: string): PendingPatch[] {
  const dir = path.join(sessionsRoot(), ".patches", sessionKey(sessionId));
  if (!fs.existsSync(dir)) return [];
  const out: PendingPatch[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    } catch {
      /* a corrupt patch file is ignored rather than breaking the whole list */
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export function getPatch(sessionId: string, id: string): PendingPatch | null {
  try {
    return JSON.parse(fs.readFileSync(patchFile(sessionId, id), "utf8"));
  } catch {
    return null;
  }
}

export function setPatchStatus(sessionId: string, id: string, status: PendingPatch["status"]): PendingPatch | null {
  const p = getPatch(sessionId, id);
  if (!p) return null;
  p.status = status;
  return savePatch(p);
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
 * Propose a change to a file in the session workspace.
 *
 * Nothing is written until the change is approved – the caller receives a diff and applies
 * the patch later through `applyPatch()`.
 */
export function proposePatch(
  sessionId: string,
  input: {
    path: string;
    reason?: string;
    edits?: Edit[];
    diff?: string;
    content?: string;
    kind?: PatchKind;
  },
  opts: { root?: string; kind?: "session" | "local" } = {},
): ProposeResult {
  const rel = String(input.path ?? "").replace(/^[/\\]+/, "");
  if (!rel) throw new Error("A file path is required.");

  // Everything below runs inside the folder the agent is working in – the chat sandbox by
  // default, or the machine's own folder when local access is switched on.
  const inRoot = opts.root
    ? <T,>(fn: () => T) => runInRootKind(opts.root!, opts.kind ?? "local", fn)
    : <T,>(fn: () => T) => inSession(sessionId, fn);

  return inRoot(() => {
    const abs = safe(rel);

    let previous = "";
    let exists = false;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const r = readText(rel);
      if (r.binary) throw new Error(`'${rel}' is a binary file and cannot be patched.`);
      previous = r.text;
      exists = true;
    }

    let next: string;
    let diff: string;

    if (typeof input.diff === "string" && input.diff.trim()) {
      // A unified diff from the model.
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

    if (next === previous) {
      throw new Error("The patch would not change anything.");
    }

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
      abs,
    };
    savePatch(patch);
    return { patch, preview: next };
  });
}

function normaliseDiff(d: string): string {
  const lines = d.replace(/\r\n/g, "\n").split("\n");
  return lines.join("\n");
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

/** Apply an approved patch to the session workspace. */
export function applyPatch(sessionId: string, id: string): { ok: boolean; path: string; message: string } {
  const p = getPatch(sessionId, id);
  if (!p) return { ok: false, path: "", message: "That patch no longer exists." };
  if (p.status === "applied") return { ok: true, path: p.path, message: "Already applied." };
  if (p.status === "rejected") return { ok: false, path: p.path, message: "That patch was rejected." };
  return inSession(sessionId, () => {
    try {
      if (p.kind === "delete") {
        const abs = p.abs ?? safe(p.path);
        if (fs.existsSync(abs)) fs.rmSync(abs, { force: true, recursive: true });
      } else {
        const abs = p.abs ?? safe(p.path);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, p.next ?? "");
      }
      setPatchStatus(sessionId, id, "applied");
      return { ok: true, path: p.path, message: `${p.title} applied.` };
    } catch (e) {
      return { ok: false, path: p.path, message: (e as Error).message };
    }
  });
}

/** Discard a pending patch. */
export function rejectPatch(sessionId: string, id: string): { ok: boolean; message: string } {
  const p = setPatchStatus(sessionId, id, "rejected");
  if (!p) return { ok: false, message: "That patch no longer exists." };
  return { ok: true, message: "Patch discarded." };
}

/* -------------------------------------------------------------------------- */
/*                            direct file writes                               */
/* -------------------------------------------------------------------------- */

/** Write a file straight into the session workspace (no approval needed). */
export function saveSessionFile(sessionId: string, rel: string, content: string, append = false): number {
  return inSession(sessionId, () => {
    const clean = rel.replace(/^[/\\]+/, "");
    if (!clean) throw new Error("A file path is required.");
    mkdir(path.dirname(clean));
    return writeFile(clean, content, append);
  });
}

/** Read a file from the session workspace. */
export function readSessionFile(sessionId: string, rel: string): { text: string; size: number; binary: boolean } {
  return inSession(sessionId, () => {
    const r = readText(rel.replace(/^[/\\]+/, ""));
    return { text: r.text, size: r.size, binary: r.binary };
  });
}

/** Remove every session workspace except the ones listed in `keep`. */
export function pruneSessions(keep: string[] = [], maxAgeMs = 1000 * 60 * 60 * 24 * 14) {
  const base = sessionsRoot();
  if (!fs.existsSync(base)) return 0;
  const keepSet = new Set(keep.map((k) => sessionKey(k)));
  let removed = 0;
  const now = Date.now();
  for (const d of fs.readdirSync(base)) {
    if (d === ".patches") continue;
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
