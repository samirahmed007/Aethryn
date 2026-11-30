import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import JSZip from "jszip";
import { WS_ROOT } from "./roots";

export { WS_ROOT };

/**
 * The root every tool resolves against for the duration of the current async context.
 *
 * A chat session gets its own workspace directory so two chats never share files. The root is
 * carried in an AsyncLocalStorage so the whole tool layer keeps the same call signatures –
 * the agent simply runs inside `runInRoot()` and every relative path becomes session-scoped.
 *
 * The kind matters because a local-environment root allows absolute paths inside it, while a
 * sandboxed session root only ever resolves relative paths.
 */
export type RootKind = "session" | "project" | "local" | "workspace";
type RootScope = { root: string; kind: RootKind; key: string };
const rootStore = new AsyncLocalStorage<RootScope>();

/** Run `fn` with every workspace operation rooted at `root`. */
export function runInRoot<T>(root: string, fn: () => T): T {
  return rootStore.run({ root, kind: "session", key: "" }, fn);
}

/** Run `fn` with every workspace operation rooted at `root` and tagged with a kind. */
export function runInRootKind<T>(root: string, kind: RootKind, fn: () => T): T {
  return rootStore.run({ root, kind, key: "" }, fn);
}

/**
 * Run `fn` with every workspace operation rooted at `root` and tied to a store key.
 *
 * The key is what identifies the folder in the workspace store, so the file tools work the
 * same whether the files live on disk or in the database.
 */
export function runInStore<T>(root: string, key: string, kind: RootKind, fn: () => T): T {
  return rootStore.run({ root, kind, key }, fn);
}

/** The root in effect for the current async context. */
export function currentRoot(): string {
  return rootStore.getStore()?.root ?? WS_ROOT;
}

/** The kind of the root in effect for the current async context. */
export function currentRootKind(): RootKind {
  return rootStore.getStore()?.kind ?? "workspace";
}

/** The store key in effect for the current async context, if any. */
export function currentStoreKey(): string {
  return rootStore.getStore()?.key ?? "";
}

export function ensureRoot(root = currentRoot()) {
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function safe(rel: string): string {
  const root = currentRoot();
  ensureRoot(root);
  const raw = String(rel ?? "").trim();
  // Absolute paths are accepted when they point inside the root – this is what makes the
  // agent's local-environment mode usable, because a real path on the machine is absolute.
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw.replace(/^[/\\]+/, ""));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`Path '${rel}' escapes the workspace.`);
  return abs;
}
export const relOf = (abs: string) => {
  const rel = path.relative(currentRoot(), abs);
  return (rel || path.basename(abs)).split(path.sep).join("/");
};

export type TreeNode = { name: string; path: string; type: "dir" | "file"; size?: number; mtime?: number; children?: TreeNode[] };
const SKIP = new Set(["node_modules", ".git", "__pycache__", ".venv", ".next", "venv", ".cache"]);

export function tree(rel = "", depth = 4, includeSkipped = false): TreeNode[] {
  const abs = safe(rel);
  if (!fs.existsSync(abs)) return [];
  const out: TreeNode[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))) {
    const p = path.join(abs, e.name);
    const r = relOf(p);
    if (e.isDirectory()) {
      const skip = !includeSkipped && SKIP.has(e.name);
      out.push({ name: e.name, path: r, type: "dir", children: depth > 1 && !skip ? tree(r, depth - 1, includeSkipped) : [] });
    } else {
      const st = fs.statSync(p);
      out.push({ name: e.name, path: r, type: "file", size: st.size, mtime: st.mtimeMs });
    }
  }
  return out;
}

export function isBinary(buf: Buffer) {
  const n = Math.min(buf.length, 4000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export function readText(rel: string, maxBytes = 5_000_000) {
  const abs = safe(rel);
  const st = fs.statSync(abs);
  if (st.isDirectory()) throw new Error(`'${rel}' is a directory.`);
  const buf = fs.readFileSync(abs);
  if (isBinary(buf)) return { binary: true as const, size: st.size, text: "" };
  return { binary: false as const, size: st.size, text: buf.subarray(0, maxBytes).toString("utf8"), truncated: buf.length > maxBytes };
}

export function writeFile(rel: string, content: string | Buffer, append = false) {
  const abs = safe(rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  if (append) fs.appendFileSync(abs, content);
  else fs.writeFileSync(abs, content);
  return fs.statSync(abs).size;
}
export function removePath(rel: string) {
  const abs = safe(rel);
  if (abs === currentRoot()) throw new Error("Cannot delete the workspace root.");
  fs.rmSync(abs, { recursive: true, force: true });
}
export function movePath(from: string, to: string) {
  const a = safe(from);
  const b = safe(to);
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.renameSync(a, b);
}
export function mkdir(rel: string) {
  fs.mkdirSync(safe(rel), { recursive: true });
}

/* ---------------- archives ---------------- */

function addToZip(zip: JSZip, abs: string, base: string) {
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    for (const e of fs.readdirSync(abs)) {
      if (e === "node_modules" || e === ".git" || e === "__pycache__") continue;
      addToZip(zip, path.join(abs, e), base ? base + "/" + e : e);
    }
  } else zip.file(base, fs.readFileSync(abs));
}
export async function zipBuffer(paths: string[]) {
  const zip = new JSZip();
  const root = currentRoot();
  for (const p of paths) {
    const abs = safe(p);
    if (!fs.existsSync(abs)) throw new Error(`'${p}' does not exist.`);
    if (abs === root) addToZip(zip, abs, "");
    else addToZip(zip, abs, path.basename(abs));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
export async function createArchive(paths: string[], output: string) {
  const buf = await zipBuffer(paths);
  writeFile(output, buf);
  return buf.length;
}
export async function extractArchive(rel: string, dest: string) {
  const zip = await JSZip.loadAsync(fs.readFileSync(safe(rel)));
  let n = 0;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const target = path.join(dest, name);
    writeFile(target, await entry.async("nodebuffer"));
    n++;
  }
  return n;
}

/* ---------------- processes ---------------- */

const ENV = () => ({
  ...process.env,
  CI: "1",
  PIP_BREAK_SYSTEM_PACKAGES: "1",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  npm_config_yes: "true",
  FORCE_COLOR: "0",
  PYTHONUNBUFFERED: "1",
});
const SHELL = process.platform === "win32" ? true : "/bin/bash";

export type ExecResult = { code: number | null; output: string; timedOut: boolean; ms: number };

export function runCommand(command: string, opts: { cwd?: string; timeoutSec?: number; onData?: (s: string) => void; signal?: AbortSignal }): Promise<ExecResult> {
  const cwd = safe(opts.cwd ?? "");
  fs.mkdirSync(cwd, { recursive: true });
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: SHELL, env: ENV(), detached: process.platform !== "win32" });
    let out = "";
    let timedOut = false;
    const push = (b: Buffer) => {
      const s = b.toString("utf8");
      out += s;
      if (out.length > 4_000_000) out = out.slice(-3_000_000);
      opts.onData?.(s);
    };
    child.stdout?.on("data", push);
    child.stderr?.on("data", push);
    const kill = () => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* */ }
    };
    const timer = opts.timeoutSec ? setTimeout(() => { timedOut = true; kill(); }, opts.timeoutSec * 1000) : null;
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.on("error", (e) => {
      out += `\n[spawn error] ${e.message}`;
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, output: out, timedOut, ms: Date.now() - start });
    });
  });
}

type Bg = { id: string; command: string; child: ChildProcess; log: string; startedAt: number; exited: number | null | undefined };
const g = globalThis as unknown as { __aethBg?: Map<string, Bg> };
const bg = (g.__aethBg ??= new Map<string, Bg>());

export function startBackground(command: string, cwd = "") {
  const abs = safe(cwd);
  fs.mkdirSync(abs, { recursive: true });
  const id = "p" + Math.random().toString(36).slice(2, 7);
  const child = spawn(command, { cwd: abs, shell: SHELL, env: ENV(), detached: process.platform !== "win32" });
  const rec: Bg = { id, command, child, log: "", startedAt: Date.now(), exited: undefined };
  const push = (b: Buffer) => {
    rec.log += b.toString("utf8");
    if (rec.log.length > 500_000) rec.log = rec.log.slice(-300_000);
  };
  child.stdout?.on("data", push);
  child.stderr?.on("data", push);
  child.on("close", (c) => (rec.exited = c));
  bg.set(id, rec);
  return id;
}
export function bgLog(id: string, tail = 6000) {
  const r = bg.get(id);
  if (!r) throw new Error(`No background process '${id}'.`);
  return { running: r.exited === undefined, exitCode: r.exited, log: r.log.slice(-tail) };
}
export function bgStop(id: string) {
  const r = bg.get(id);
  if (!r) throw new Error(`No background process '${id}'.`);
  try {
    if (process.platform !== "win32" && r.child.pid) process.kill(-r.child.pid, "SIGTERM");
    else r.child.kill();
  } catch { /* */ }
  return true;
}
export function bgList() {
  return [...bg.values()].map((r) => ({ id: r.id, command: r.command, running: r.exited === undefined, startedAt: r.startedAt }));
}

export function mimeFor(name: string) {
  const ext = path.extname(name).toLowerCase();
  const m: Record<string, string> = {
    ".html": "text/html", ".htm": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".md": "text/markdown", ".txt": "text/plain",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".pdf": "application/pdf",
    ".zip": "application/zip", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".csv": "text/csv", ".xml": "application/xml",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return m[ext] ?? "application/octet-stream";
}

/* -------------------------------------------------------------------------- */
/*                     store-backed file operations                             */
/* -------------------------------------------------------------------------- */

/**
 * The file operations the agent and the interface use, on top of the workspace store.
 *
 * When the current context is tied to a store key the files are read from and written to the
 * workspace store – on disk for a self-hosted install, in the database on a serverless
 * platform. Otherwise they fall back to the plain folder on disk.
 */

async function storeScope() {
  const key = currentStoreKey();
  return key ? key : null;
}

export async function readFileIn(rel: string, maxBytes = 5_000_000): Promise<{ binary: boolean; size: number; text: string; truncated?: boolean }> {
  const key = await storeScope();
  if (key) {
    const { getStore, cleanRel } = await import("./ws-store");
    const buf = await getStore().read(key, cleanRel(rel));
    if (!buf) throw new Error(`'${rel}' does not exist.`);
    if (isBinary(buf)) return { binary: true as const, size: buf.length, text: "" };
    return { binary: false as const, size: buf.length, text: buf.subarray(0, maxBytes).toString("utf8"), truncated: buf.length > maxBytes };
  }
  return readText(rel, maxBytes);
}

export async function writeFileIn(rel: string, content: string | Buffer, append = false): Promise<number> {
  const key = await storeScope();
  if (key) {
    const { getStore, cleanRel } = await import("./ws-store");
    return getStore().write(key, cleanRel(rel), content, append);
  }
  return writeFile(rel, content, append);
}

export async function removePathIn(rel: string): Promise<void> {
  const key = await storeScope();
  if (key) {
    const { getStore, cleanRel } = await import("./ws-store");
    await getStore().remove(key, cleanRel(rel));
    return;
  }
  removePath(rel);
}

export async function movePathIn(from: string, to: string): Promise<void> {
  const key = await storeScope();
  if (key) {
    const { getStore, cleanRel } = await import("./ws-store");
    await getStore().move(key, cleanRel(from), cleanRel(to));
    return;
  }
  movePath(from, to);
}

export async function mkdirIn(rel: string): Promise<void> {
  const key = await storeScope();
  if (key) {
    const { getStore, cleanRel } = await import("./ws-store");
    await getStore().mkdir(key, cleanRel(rel));
    return;
  }
  mkdir(rel);
}

export async function treeIn(rel = "", depth = 4): Promise<TreeNode[]> {
  const key = await storeScope();
  if (key) {
    const { getStore, buildTree } = await import("./ws-store");
    const entries = await getStore().list(key);
    const all = buildTree(entries);
    return rel ? all.filter((n) => n.path.startsWith(rel)) : all;
  }
  return tree(rel, depth);
}
