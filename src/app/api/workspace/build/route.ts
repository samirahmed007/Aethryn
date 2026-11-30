import fs from "node:fs";
import path from "node:path";
import { bad, json, wrap } from "@/lib/api";
import { runInRootKind, safe } from "@/lib/workspace";
import { getProject, projectDir } from "@/lib/projects";
import { sessionRoot } from "@/lib/session-workspace";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Building a project.
 *
 * The preview panel needs a built page before it can show anything, so this runs the
 * project's own build script – the same `npm run build` a developer would type.
 */

function resolveRoot(kind: string, id: string): string | null {
  if (!id) return null;
  if (kind === "session") {
    try {
      return sessionRoot(id);
    } catch {
      return null;
    }
  }
  const p = getProject(id);
  return p ? projectDir(p.id, p.kind) : null;
}

/** The build command a project declares, if it declares one. */
export function buildCommand(root: string): { command: string; script: string } | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(safe("package.json"), "utf8"));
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
  const root = resolveRoot(kind, id);
  if (!root) return bad("That folder no longer exists.");

  const found = runInRootKind(root, kind === "session" ? "session" : "project", () => buildCommand(root));
  if (!found) {
    return json({
      ok: true,
      command: null,
      message: "This project has no build step. A plain HTML page can be previewed as it is.",
      output: "",
    });
  }

  const { runCommand } = await import("@/lib/workspace");
  const r = await runInRootKind(root, kind === "session" ? "session" : "project", () =>
    runCommand(found.command, { timeoutSec: 50 }),
  );

  // Work out whether something was produced that the preview can show.
  const produced: string[] = [];
  for (const d of OUTPUT_DIRS) {
    try {
      const abs = path.join(root, d);
      if (!fs.existsSync(abs)) continue;
      const hasIndex = ["index.html", "index.htm"].some((f) => fs.existsSync(path.join(abs, f)));
      if (hasIndex) produced.push(d);
    } catch {
      /* ignore a folder we cannot read */
    }
  }
  let entry = "";
  for (const d of produced) {
    const idx = ["index.html", "index.htm"].find((f) => fs.existsSync(path.join(root, d, f)));
    if (idx) {
      entry = `${d}/${idx}`;
      break;
    }
  }
  if (!entry && fs.existsSync(path.join(root, "index.html"))) entry = "index.html";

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
