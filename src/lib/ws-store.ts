import fs from "node:fs";
import path from "node:path";
import { db } from "@/db";
import { storageBase } from "./roots";
import { workspaceFiles } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";

/**
 * The workspace store.
 *
 * Aethryn's workspace has to work in two very different places:
 *
 *  - **Self-hosted** – the files live on disk, in the folder you chose, and everything is
 *    fast and permanent.
 *  - **Serverless** – the deployment directory is read-only and every route runs in its own
 *    instance, so a file written by one request would be invisible to the next. There the
 *    workspace is kept in the database instead: durable, and shared between routes.
 *
 * Both back-ends implement the same small interface, so every feature above it – projects,
 * previews, patches, the agent's file tools – works the same either way.
 */

/** True on a platform where the local filesystem is not shared between requests. */
export const IS_SERVERLESS = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.FUNCTION_NAME || process.env.K_SERVICE);

/**
 * The back-end to use.
 *
 * On a serverless platform the database is the only choice. A self-hosted install uses the
 * files on disk by default, and can be told to use the database instead with
 * `AETHRYN_WORKSPACE_STORE=db`.
 */
export function storeBackend(): "fs" | "db" {
  const forced = String(process.env.AETHRYN_WORKSPACE_STORE ?? "").toLowerCase();
  if (forced === "db") return "db";
  if (forced === "fs") return "fs";
  return IS_SERVERLESS ? "db" : "fs";
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

/** The maximum size of a single file kept in the database store (8 MB). */
export const MAX_DB_FILE = 8 * 1024 * 1024;

export type StoreEntry = {
  path: string;
  isDir: boolean;
  size: number;
  mtime: number;
};

export interface WorkspaceStore {
  /** Every entry inside a root, flat, with forward-slash paths. */
  list(root: string): Promise<StoreEntry[]>;
  read(root: string, rel: string): Promise<Buffer | null>;
  write(root: string, rel: string, data: Buffer | string, append?: boolean): Promise<number>;
  remove(root: string, rel: string): Promise<void>;
  mkdir(root: string, rel: string): Promise<void>;
  stat(root: string, rel: string): Promise<{ size: number; mtime: number } | null>;
  exists(root: string, rel: string): Promise<boolean>;
  /** Move or rename a file. */
  move(root: string, from: string, to: string): Promise<void>;
  /**
   * Move everything from one root into another.
   *
   * This is how a chat sandbox becomes a project: the files are *moved*, never copied, so a
   * project can never end up with two versions of the same work.
   */
  moveRoot(from: string, to: string): Promise<number>;
}

/* -------------------------------------------------------------------------- */
/*                            the on-disk store                                */
/* -------------------------------------------------------------------------- */

/** Where a root lives on disk. The key uses forward slashes, the disk uses the platform separator. */
export function fsDirFor(root: string): string {
  const [kind, ...rest] = root.split(":");
  const id = rest.join(":");
  const area = kind === "media" ? "media" : kind === "session" ? "sessions" : kind === "patch" ? "patches" : kind === "studio" ? "studio" : "projects";
  return path.join(storageBase(), area, id);
}

const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", ".next", ".cache", ".turbo", "dist"]);

const fsStore: WorkspaceStore = {
  async list(root) {
    const dir = fsDirFor(root);
    const out: StoreEntry[] = [];
    const walk = (abs: string, prefix: string, depth: number) => {
      if (depth > 8) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name === ".aethryn.json" || e.name === ".aethryn") continue;
        const p = path.join(abs, e.name);
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        let st: fs.Stats;
        try {
          st = fs.statSync(p);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          out.push({ path: rel, isDir: true, size: 0, mtime: st.mtimeMs });
          if (!SKIP_DIRS.has(e.name)) walk(p, rel, depth + 1);
        } else {
          out.push({ path: rel, isDir: false, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    try {
      walk(dir, "", 0);
    } catch {
      /* an unreadable folder simply has no files */
    }
    return out;
  },

  async read(root, rel) {
    try {
      return fs.readFileSync(path.join(fsDirFor(root), rel));
    } catch {
      return null;
    }
  },

  async write(root, rel, data, append = false) {
    const abs = path.join(fsDirFor(root), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (append) fs.appendFileSync(abs, buf);
    else fs.writeFileSync(abs, buf);
    return buf.length;
  },

  async remove(root, rel) {
    try {
      fs.rmSync(path.join(fsDirFor(root), rel), { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  },

  async mkdir(root, rel) {
    try {
      fs.mkdirSync(path.join(fsDirFor(root), rel), { recursive: true });
    } catch {
      /* already there */
    }
  },

  async stat(root, rel) {
    try {
      const st = fs.statSync(path.join(fsDirFor(root), rel));
      return { size: st.size, mtime: st.mtimeMs };
    } catch {
      return null;
    }
  },

  async exists(root, rel) {
    try {
      return fs.existsSync(path.join(fsDirFor(root), rel));
    } catch {
      return false;
    }
  },

  async move(root, from, to) {
    const abs = path.join(fsDirFor(root), from);
    const dest = path.join(fsDirFor(root), to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(abs, dest);
  },

  async moveRoot(from, to) {
    const src = fsDirFor(from);
    const dst = fsDirFor(to);
    if (!fs.existsSync(src)) return 0;
    const entries = await this.list(from);
    const files = entries.filter((e) => !e.isDir);
    // Merge into the destination, file by file, so an existing project keeps what it has.
    for (const e of files) {
      const target = path.join(dst, e.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.copyFileSync(path.join(src, e.path), target);
      } catch {
        /* a file that cannot be copied is left behind */
      }
    }
    try {
      fs.rmSync(src, { recursive: true, force: true });
    } catch {
      /* the copy already happened */
    }
    return files.length;
  },
};

/* -------------------------------------------------------------------------- */
/*                          the database store                                 */
/* -------------------------------------------------------------------------- */

const dbStore: WorkspaceStore = {
  async list(root) {
    const rows = await db.select().from(workspaceFiles).where(eq(workspaceFiles.root, root));
    return rows.map((r) => ({
      path: r.path,
      isDir: false,
      size: r.size,
      mtime: new Date(r.mtime).getTime(),
    }));
  },

  async read(root, rel) {
    const rows = await db
      .select()
      .from(workspaceFiles)
      .where(and(eq(workspaceFiles.root, root), eq(workspaceFiles.path, rel)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return row.encoding === "base64" ? Buffer.from(row.content, "base64") : Buffer.from(row.content, "utf8");
  },

  async write(root, rel, data, append = false) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length > MAX_DB_FILE) throw new Error(`That file is larger than ${Math.round(MAX_DB_FILE / 1024 / 1024)} MB, which the database store cannot hold.`);

    // Binary data is kept as base64. Text is anything with no NUL bytes that is valid UTF-8; a
    // lossy UTF-8 decode would silently corrupt an image or archive.
    const isBinary = buf.subarray(0, 4000).includes(0) || !isValidUtf8(buf);
    const content = isBinary ? buf.toString("base64") : buf.toString("utf8");
    const encoding = isBinary ? "base64" : "utf8";

    const existing = await db
      .select()
      .from(workspaceFiles)
      .where(and(eq(workspaceFiles.root, root), eq(workspaceFiles.path, rel)))
      .limit(1);

    if (existing[0]) {
      if (!append) {
        await db
          .update(workspaceFiles)
          .set({ content, encoding, size: buf.length, mtime: new Date() })
          .where(eq(workspaceFiles.id, existing[0].id));
        return buf.length;
      }
      const prev = existing[0].encoding === "base64" ? Buffer.from(existing[0].content, "base64") : Buffer.from(existing[0].content, "utf8");
      const merged = Buffer.concat([prev, buf]);
      const binary = isBinary || existing[0].encoding === "base64";
      await db
        .update(workspaceFiles)
        .set({
          content: binary ? merged.toString("base64") : merged.toString("utf8"),
          encoding: binary ? "base64" : "utf8",
          size: merged.length,
          mtime: new Date(),
        })
        .where(eq(workspaceFiles.id, existing[0].id));
      return merged.length;
    }

    await db.insert(workspaceFiles).values({
      root,
      path: rel,
      content,
      encoding,
      size: buf.length,
      mtime: new Date(),
    });
    return buf.length;
  },

  async remove(root, rel) {
    await db.delete(workspaceFiles).where(and(eq(workspaceFiles.root, root), eq(workspaceFiles.path, rel)));
    // A folder is stored as the paths underneath it, so remove everything below it.
    await db.delete(workspaceFiles).where(sql`${workspaceFiles.root} = ${root} AND ${workspaceFiles.path} LIKE ${rel + "/%"}`);
  },

  async mkdir() {
    // Folders are implicit in the database store – they exist as long as a file does.
  },

  async stat(root, rel) {
    const rows = await db
      .select()
      .from(workspaceFiles)
      .where(and(eq(workspaceFiles.root, root), eq(workspaceFiles.path, rel)))
      .limit(1);
    if (!rows[0]) return null;
    return { size: rows[0].size, mtime: new Date(rows[0].mtime).getTime() };
  },

  async exists(root, rel) {
    return (await this.stat(root, rel)) !== null;
  },

  async move(root, from, to) {
    const buf = await this.read(root, from);
    if (!buf) throw new Error(`'${from}' does not exist.`);
    await this.write(root, to, buf);
    await this.remove(root, from);
  },

  async moveRoot(from, to) {
    if (from === to) return 0;
    const rows = await db.select().from(workspaceFiles).where(eq(workspaceFiles.root, from));
    if (!rows.length) return 0;
    // The target keeps its own files; only the paths that clash are replaced. The clashes are
    // removed one by one – a single statement with a list of paths is not portable across the
    // drivers Aethryn can run on.
    for (const r of rows) {
      await db
        .delete(workspaceFiles)
        .where(and(eq(workspaceFiles.root, to), eq(workspaceFiles.path, r.path)))
        .catch(() => undefined);
    }
    await db.update(workspaceFiles).set({ root: to }).where(eq(workspaceFiles.root, from));
    return rows.length;
  },
};

/* -------------------------------------------------------------------------- */

let store: WorkspaceStore | null = null;

/** The store that suits this deployment. */
export function getStore(): WorkspaceStore {
  if (!store) store = storeBackend() === "db" ? dbStore : fsStore;
  return store;
}

/** True when the workspace is kept in the database rather than on disk. */
export function storeInDatabase(): boolean {
  return storeBackend() === "db";
}

/**
 * True when the files survive a restart.
 *
 * On a serverless deployment they live in the database, so they do. On a self-hosted install
 * they live on disk – unless the workspace folder is read-only, in which case the platform's
 * temporary storage is used and the files only last as long as the process.
 */
export function workspaceIsDurable(): boolean {
  if (storeInDatabase()) return true;
  return storageBase() === path.resolve(process.env.AETHRYN_WORKSPACE || path.join(process.cwd(), "workspace"));
}

/** A safe relative path – no traversal, forward slashes, no leading slash. */
export function cleanRel(rel: string): string {
  return String(rel ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
}

/* -------------------------------------------------------------------------- */
/*                                   trees                                     */
/* -------------------------------------------------------------------------- */

export type TreeNode = { name: string; path: string; type: "dir" | "file"; size?: number; mtime?: number; children?: TreeNode[] };

/** Build a nested tree from a flat list of paths. */
export function buildTree(entries: StoreEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const e of entries) {
    if (e.isDir) continue;
    const parts = e.path.split("/").filter(Boolean);
    if (!parts.length) continue;
    let level = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      let dir = level.find((n) => n.type === "dir" && n.name === seg);
      if (!dir) {
        dir = { name: seg, path: parts.slice(0, i + 1).join("/"), type: "dir", children: [] };
        level.push(dir);
      }
      level = dir.children ?? [];
    }
    level.push({ name: parts[parts.length - 1], path: e.path, type: "file", size: e.size, mtime: e.mtime });
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    for (const n of nodes) if (n.children) sort(n.children);
  };
  sort(root);
  return root;
}

/**
 * Every root of one kind that holds files.
 *
 * The Workspace page uses it to list the conversations that have files, without keeping a
 * separate registry: a root exists exactly when it has something in it.
 */
export async function listRootsOfKind(kind: "session" | "project" | "media" | "patch"): Promise<string[]> {
  if (storeBackend() === "db") {
    const rows = await db
      .selectDistinct({ root: workspaceFiles.root })
      .from(workspaceFiles)
      .where(sql`${workspaceFiles.root} like ${kind + ":%"}`);
    return rows.map((r) => r.root).sort();
  }
  const area = kind === "media" ? "media" : kind === "session" ? "sessions" : kind === "patch" ? "patches" : "projects";
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(path.join(storageBase(), area), { withFileTypes: true }).then((list) => list.filter((d) => d.isDirectory()).map((d) => d.name));
  } catch {
    return [];
  }
  return names.sort().map((n) => `${kind}:${n}`);
}
