import fs from "node:fs";
import path from "node:path";
import { bad, json, wrap } from "@/lib/api";
import { runInRootKind, runCommand } from "@/lib/workspace";
import { getProject, projectKey } from "@/lib/projects";
import { sessionRootKey } from "@/lib/session-workspace";
import { getStore, fsDirFor } from "@/lib/ws-store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Building a project.
 *
 * The preview panel needs a built page before it can show anything, so this runs the
 * project's own build script – the same `npm run build` a developer would type.
 *
 * A build needs a real folder and a real Node installation, so it only works on a
 * self-hosted install. Everywhere else the panel says so rather than pretending.
 */

async function resolveRoot(kind: string, id: string): Promise<{ key: string; dir: string } | null> {
  if (!id) return null;
  if (kind === "session") {
    return { key: sessionRootKey(id), dir: fsDirFor(sessionRootKey(id)) };
  }
  const p = await getProject(id);
  if (!p) return null;
  return { key: projectKey(p.id, p.kind), dir: p.path };
}

/** The build command a project declares, if it declares one. */
async function buildCommand(rootKey: string): Promise<{ command: string; script: string } | null> {
  try {
    const buf = await getStore().read(rootKey, "package.json");
    if (!buf) return null;
    const pkg = JSON.parse(buf.toString("utf8"));
    const scripts = pkg.scripts ?? {};
    const script = ["build", "compile", "generate"].find((s) => typeof scripts[s] === "string");
    if (!script) return null;
    return { command: `npm run ${script}`, script };
  } catch {
    return null;
  }
}

/** Every folder that might hold the built output, in the order they are looked for. */
export const OUTPUT_DIRS = ["dist", "build", "out", ".next/static", "public"];

export const POST = wrap(async (req) => {
  const b = await req.json();
  const kind = String(b.kind ?? "project");
  const id = String(b.id ?? "");
  const root = await resolveRoot(kind, id);
  if (!root) return bad("That folder no longer exists.");

  const found = await buildCommand(root.key);
  if (!found) {
    return json({
      ok: true,
      command: null,
      message: "This project has no build step. A plain HTML page can be previewed as it is.",
      output: "",
    });
  }

  // A build needs a real folder on disk.
  if (!root.dir || !fs.existsSync(root.dir)) {
    return json({
      ok: false,
      command: found.command,
      message:
        "Building needs the project on this machine. Run Aethryn yourself (npm run build && npm start) to build and preview it there.",
      output: "",
    });
  }

  const r = await runInRootKind(root.dir, "project", () => runCommand(found.command, { timeoutSec: 50 }));

  // Work out whether something was produced that the preview can show.
  const store = getStore();
  let entry = "";
  for (const d of OUTPUT_DIRS) {
    for (const name of ["index.html", "index.htm"]) {
      if (await store.exists(root.key, `${d}/${name}`)) {
        entry = `${d}/${name}`;
        break;
      }
    }
    if (entry) break;
  }
  if (!entry && (await store.exists(root.key, "index.html"))) entry = "index.html";

  return json({
    ok: r.code === 0,
    command: found.command,
    entry,
    output: r.output.slice(-8000),
    exitCode: r.code,
    message:
      r.code === 0
        ? entry
          ? `Built. The preview now shows ${entry}.`
          : "Build finished, but it did not produce an index page."
        : "The build failed. The output below says why.",
  });
});
