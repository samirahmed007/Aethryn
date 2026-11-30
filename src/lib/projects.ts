import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { db } from "@/db";
import { workspaceProjects } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getStore, fsDirFor, cleanRel, storeInDatabase, workspaceIsDurable, buildTree } from "./ws-store";
import { WS_ROOT } from "./workspace";
import type { TreeNode } from "./ws-store";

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
  /** Number of files. */
  files: number;
  /** Total size in bytes. */
  size: number;
  /** Absolute path on disk – empty when the workspace lives in the database. */
  path: string;
};

const META = ".aethryn.json";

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

/** The key a project's files are stored under. */
export function projectKey(id: string, kind: ProjectKind = "chat"): string {
  return `${kind === "media" ? "media" : "project"}:${id}`;
}

/** The directory a project lives in on disk. */
export function projectDir(id: string, kind: ProjectKind = "chat"): string {
  return fsDirFor(projectKey(id, kind));
}

/** True when a project with this id already exists. */
async function idExists(id: string, kind: ProjectKind): Promise<boolean> {
  if (storeInDatabase()) {
    const rows = await db.select().from(workspaceProjects).where(eq(workspaceProjects.id, id)).limit(1);
    if (rows[0]) return true;
  }
  return fs.existsSync(fsDirFor(projectKey(id, kind)));
}

/** A folder name that is not taken yet. */
export async function uniqueId(base: string, kind: ProjectKind = "chat"): Promise<string> {
  const id = slugify(base);
  if (!(await idExists(id, kind))) return id;
  for (let i = 2; i < 200; i++) {
    const candidate = `${id}-${i}`;
    if (!(await idExists(candidate, kind))) return candidate;
  }
  return `${id}-${crypto.randomUUID().slice(0, 6)}`;
}

/* -------------------------------------------------------------------------- */
/*                               metadata                                      */
/* -------------------------------------------------------------------------- */

type Meta = {
  id: string;
  name: string;
  kind: ProjectKind;
  description: string;
  sessionId: string;
  createdAt: number;
  updatedAt: number;
};

async function readMeta(id: string, kind: ProjectKind): Promise<Meta | null> {
  if (storeInDatabase()) {
    const rows = await db.select().from(workspaceProjects).where(eq(workspaceProjects.id, id)).limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      kind: r.kind as ProjectKind,
      description: r.description,
      sessionId: r.sessionId,
      createdAt: new Date(r.createdAt).getTime(),
      updatedAt: new Date(r.updatedAt).getTime(),
    };
  }
  try {
    const raw = fs.readFileSync(path.join(projectDir(id, kind), META), "utf8");
    const m = JSON.parse(raw) as Meta;
    if (!m.id) return null;
    return m;
  } catch {
    return null;
  }
}

async function writeMeta(meta: Meta): Promise<void> {
  if (storeInDatabase()) {
    const existing = await db.select().from(workspaceProjects).where(eq(workspaceProjects.id, meta.id)).limit(1);
    if (existing[0]) {
      await db
        .update(workspaceProjects)
        .set({
          name: meta.name,
          kind: meta.kind,
          description: meta.description,
          sessionId: meta.sessionId,
          updatedAt: new Date(meta.updatedAt),
        })
        .where(eq(workspaceProjects.id, meta.id));
    } else {
      await db.insert(workspaceProjects).values({
        id: meta.id,
        name: meta.name,
        kind: meta.kind,
        description: meta.description,
        sessionId: meta.sessionId,
        createdAt: new Date(meta.createdAt),
        updatedAt: new Date(meta.updatedAt),
      });
    }
    return;
  }
  try {
    const dir = projectDir(meta.id, meta.kind);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, META), JSON.stringify(meta, null, 2));
  } catch {
    /* metadata is best-effort */
  }
}

/* -------------------------------------------------------------------------- */
/*                              create / read                                  */
/* -------------------------------------------------------------------------- */

export async function getProject(id: string): Promise<Project | null> {
  const clean = slugify(id, "");
  if (!clean) return null;
  for (const kind of ["chat", "media"] as const) {
    const meta = await readMeta(clean, kind);
    if (meta) return withStats(meta);
  }
  return null;
}

export async function listProjects(kind?: ProjectKind): Promise<Project[]> {
  const out: Project[] = [];
  if (storeInDatabase()) {
    const rows = await db.select().from(workspaceProjects);
    for (const r of rows) {
      const meta: Meta = {
        id: r.id,
        name: r.name,
        kind: r.kind as ProjectKind,
        description: r.description,
        sessionId: r.sessionId,
        createdAt: new Date(r.createdAt).getTime(),
        updatedAt: new Date(r.updatedAt).getTime(),
      };
      out.push(await withStats(meta));
    }
  } else {
    for (const kind2 of ["chat", "media"] as const) {
      const base = fsDirFor(kind2 === "media" ? "media:" : "project:").replace(/[\\/]$/, "");
      let ids: string[] = [];
      try {
        ids = fs.readdirSync(base);
      } catch {
        ids = [];
      }
      for (const id of ids) {
        const meta = await readMeta(id, kind2);
        if (!meta) continue;
        out.push(await withStats(meta));
      }
    }
  }
  const filtered = kind ? out.filter((p) => p.kind === kind) : out;
  return filtered.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

export async function createProject(input: { name: string; kind?: ProjectKind; description?: string; sessionId?: string }): Promise<Project> {
  const kind = input.kind ?? "manual";
  const id = await uniqueId(input.name, kind);
  const meta: Meta = {
    id,
    name: input.name.trim() || "Untitled project",
    kind,
    description: input.description ?? "",
    sessionId: input.sessionId ?? "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await writeMeta(meta);
  return withStats(meta);
}

export async function renameProject(id: string, name: string): Promise<Project | null> {
  const meta = await readMeta(slugify(id, ""), "chat") ?? (await readMeta(slugify(id, ""), "media"));
  if (!meta) return null;
  meta.name = name.trim() || meta.name;
  meta.updatedAt = Date.now();
  await writeMeta(meta);
  return withStats(meta);
}

export async function deleteProject(id: string): Promise<boolean> {
  const project = await getProject(id);
  if (!project) return false;
  await getStore().remove(projectKey(project.id, project.kind), "");
  if (!storeInDatabase()) {
    try {
      fs.rmSync(projectDir(project.id, project.kind), { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }
  if (storeInDatabase()) {
    await db.delete(workspaceProjects).where(eq(workspaceProjects.id, project.id));
  }
  return true;
}

/** Record that a project was just used, so the list can be sorted by activity. */
export async function touchProject(id: string): Promise<void> {
  const meta = (await readMeta(slugify(id, ""), "chat")) ?? (await readMeta(slugify(id, ""), "media"));
  if (!meta) return;
  meta.updatedAt = Date.now();
  await writeMeta(meta);
}

/* -------------------------------------------------------------------------- */
/*                                 files                                       */
/* -------------------------------------------------------------------------- */

async function withStats(meta: Meta): Promise<Project> {
  const entries = await getStore().list(projectKey(meta.id, meta.kind));
  let files = 0;
  let size = 0;
  for (const e of entries) {
    if (e.isDir) continue;
    files++;
    size += e.size;
  }
  return {
    id: meta.id,
    name: meta.name,
    kind: meta.kind,
    description: meta.description,
    sessionId: meta.sessionId || undefined,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    files,
    size,
    path: storeInDatabase() ? "" : projectDir(meta.id, meta.kind),
  };
}

/** The file tree of a project. */
export async function projectTree(id: string): Promise<TreeNode[]> {
  const p = await getProject(id);
  if (!p) return [];
  const entries = await getStore().list(projectKey(p.id, p.kind));
  return buildTree(entries);
}

export async function projectFile(id: string, rel: string): Promise<{ text: string; size: number; binary: boolean; path: string }> {
  const p = await getProject(id);
  if (!p) throw new Error("That project no longer exists.");
  const clean = cleanRel(rel);
  const buf = await getStore().read(projectKey(p.id, p.kind), clean);
  if (!buf) throw new Error(`'${rel}' does not exist.`);
  const binary = buf.subarray(0, 4000).includes(0);
  return { text: binary ? "" : buf.toString("utf8"), size: buf.length, binary, path: clean };
}

export async function projectWrite(id: string, rel: string, content: string | Buffer, append = false): Promise<number> {
  const p = await getProject(id);
  if (!p) throw new Error("That project no longer exists.");
  const clean = cleanRel(rel);
  if (!clean) throw new Error("A file path is required.");
  return getStore().write(projectKey(p.id, p.kind), clean, content, append);
}

export async function projectDelete(id: string, rel: string): Promise<void> {
  const p = await getProject(id);
  if (!p) throw new Error("That project no longer exists.");
  await getStore().remove(projectKey(p.id, p.kind), cleanRel(rel));
}

export async function projectMkdir(id: string, rel: string): Promise<void> {
  const p = await getProject(id);
  if (!p) throw new Error("That project no longer exists.");
  await getStore().mkdir(projectKey(p.id, p.kind), cleanRel(rel));
}

export async function projectMove(id: string, from: string, to: string): Promise<void> {
  const p = await getProject(id);
  if (!p) throw new Error("That project no longer exists.");
  await getStore().move(projectKey(p.id, p.kind), cleanRel(from), cleanRel(to));
}

/**
 * Write a set of files into a project, creating it when needed.
 *
 * This is what "save all files to the workspace" uses – the code an assistant produced in a
 * plain chat becomes a real project on disk.
 *
 * When the conversation already has a sandbox, its files are *moved* into the project rather
 * than copied: one project, one set of files, no second copy of the same work.
 */
export async function saveFilesToProject(
  name: string,
  files: { path: string; content: string }[],
  opts: { kind?: ProjectKind; sessionId?: string; description?: string } = {},
): Promise<{ project: Project; written: string[]; moved: number }> {
  let project = opts.sessionId ? await findProjectBySession(opts.sessionId) : null;
  let moved = 0;
  if (!project) {
    project = await createProject({ name, kind: opts.kind ?? "chat", sessionId: opts.sessionId, description: opts.description });
  }
  // Move the chat sandbox into the project so the agent keeps working in the same place.
  if (opts.sessionId) {
    const from = `session:${opts.sessionId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const to = projectKey(project.id, project.kind);
    if (from !== to) {
      try {
        moved = await getStore().moveRoot(from, to);
      } catch {
        /* the files stay where they are */
      }
    }
  }
  const written: string[] = [];
  for (const f of files) {
    const rel = cleanRel(f.path);
    if (!rel) continue;
    try {
      await projectWrite(project.id, rel, f.content ?? "");
      written.push(rel);
    } catch {
      /* skip a file that cannot be written, keep the rest */
    }
  }
  await touchProject(project.id);
  return { project: (await getProject(project.id)) ?? project, written, moved };
}

/** The project a conversation is bound to, if there is one. */
export async function findProjectBySession(sessionId: string): Promise<Project | null> {
  if (!sessionId) return null;
  for (const kind of ["chat", "media"] as const) {
    const metas = await listProjects(kind);
    const hit = metas.find((p) => p.sessionId === sessionId);
    if (hit) return hit;
  }
  return null;
}

/** True when the workspace is kept in temporary storage rather than on disk. */
export function workspaceIsEphemeral(): boolean {
  return !workspaceIsDurable();
}

/** The workspace root, for display. */
export function workspaceRootLabel(): string {
  return WS_ROOT;
}
