import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Where Aethryn keeps its files.
 *
 * The workspace is organised in three top-level areas, each with a very different job:
 *
 *   projects/   named projects you keep – one folder per project, holding real source code
 *   sessions/   one sandbox per chat, used by the agent while it works
 *   media/      media collections for Media Studio
 *
 * On a serverless platform the deployment directory is read-only, so everything falls back
 * to the platform's temporary directory. There the files live for the lifetime of the
 * instance rather than for good – a local or self-hosted install keeps them permanently.
 */

export const WS_ROOT = path.resolve(
  process.env.AETHRYN_WORKSPACE || path.join(/* turbopackIgnore: true */ process.cwd(), "workspace"),
);

let mode: "workspace" | "temp" | null = null;

/** Where the workspace actually lives: on disk, or in the platform's temporary storage. */
export function storageMode(): "workspace" | "temp" {
  if (mode) return mode;
  try {
    fs.mkdirSync(WS_ROOT, { recursive: true });
    const probe = path.join(WS_ROOT, ".aethryn-probe");
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
    mode = "workspace";
  } catch {
    mode = "temp";
  }
  return mode;
}

/** True when the workspace only survives for the lifetime of the process. */
export function isEphemeral(): boolean {
  return storageMode() === "temp";
}

/**
 * A writable directory for one of the workspace areas.
 *
 * The directory is created on demand so a read-only deployment is detected before anything
 * tries to write into it.
 */
export function storageDir(name: string): string {
  const base = storageMode() === "workspace" ? WS_ROOT : path.join(os.tmpdir(), "aethryn");
  const dir = path.join(base, name);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* the caller will get a clear error when it tries to write */
  }
  return dir;
}

/** The directory the workspace areas really live in. */
export function storageBase(): string {
  return storageMode() === "workspace" ? WS_ROOT : path.join(os.tmpdir(), "aethryn");
}

/* The three workspace areas. */
export const PROJECTS_DIR = () => storageDir("projects");
export const SESSIONS_DIR = () => storageDir("sessions");
export const MEDIA_WORKSPACE_DIR = () => storageDir("media");

/**
 * Move anything left over from the old flat workspace layout into a project so no work is lost
 * when the workspace is restructured.
 *
 * Two things move: the old chat sandboxes (`_sessions`) become `sessions`, and any loose file
 * at the top level becomes part of an "Imported files" project. The skills folder is left
 * alone – it is where custom skills live.
 */
export function migrateLegacyWorkspace(): { moved: number } {
  if (storageMode() !== "workspace") return { moved: 0 };
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(WS_ROOT);
  } catch {
    return { moved: 0 };
  }

  // The old sandbox folder becomes the new one.
  const oldSessions = path.join(WS_ROOT, "_sessions");
  if (fs.existsSync(oldSessions)) {
    try {
      const fresh = path.join(WS_ROOT, "sessions");
      fs.mkdirSync(fresh, { recursive: true });
      for (const d of fs.readdirSync(oldSessions)) {
        const from = path.join(oldSessions, d);
        const to = path.join(fresh, d);
        if (fs.existsSync(to)) continue;
        fs.renameSync(from, to);
      }
      fs.rmSync(oldSessions, { recursive: true, force: true });
    } catch {
      /* leave it where it is – the session helper copes with both */
    }
  }

  const known = new Set(["projects", "sessions", "media", "skills", "logs", ".aethryn-probe", ".git"]);
  const legacy = entries.filter((e) => !known.has(e) && !e.startsWith(".") && e !== "_sessions");
  if (!legacy.length) return { moved: 0 };
  const target = path.join(PROJECTS_DIR(), "imported");
  try {
    fs.mkdirSync(target, { recursive: true });
    for (const e of legacy) {
      const from = path.join(WS_ROOT, e);
      const to = path.join(target, e);
      if (fs.existsSync(to)) continue;
      fs.renameSync(from, to);
    }
    writeProjectMeta(target, {
      id: "imported",
      name: "Imported files",
      kind: "manual",
      description: "Files that were in the workspace before projects existed.",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return { moved: legacy.length };
  } catch {
    return { moved: 0 };
  }
}

/** Metadata describing a project. Written by `projects.ts`; declared here to avoid a cycle. */
export type ProjectMeta = {
  id: string;
  name: string;
  kind: "chat" | "manual" | "media";
  description?: string;
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
};

export function writeProjectMeta(dir: string, meta: ProjectMeta) {
  try {
    fs.writeFileSync(path.join(dir, ".aethryn.json"), JSON.stringify(meta, null, 2));
  } catch {
    /* metadata is best-effort */
  }
}
