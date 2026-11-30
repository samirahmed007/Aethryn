import fs from "node:fs";
import path from "node:path";
import { json, bad, wrap } from "@/lib/api";
import { writeFile, runInRoot, runInRootKind, WS_ROOT } from "@/lib/workspace";
import { sessionRoot } from "@/lib/session-workspace";
import { getProject, projectDir } from "@/lib/projects";

export const dynamic = "force-dynamic";

/**
 * Upload files into a folder.
 *
 * `?session=<id>` or `?project=<id>` chooses the destination; without one the files land in
 * the shared workspace root.
 */
export const POST = wrap(async (req) => {
  const u = new URL(req.url);
  const session = u.searchParams.get("session");
  const project = u.searchParams.get("project");

  let root = WS_ROOT;
  let kind: "session" | "project" = "project";
  if (session) {
    root = sessionRoot(session);
    kind = "session";
  } else if (project) {
    const p = getProject(project);
    if (!p) return bad("That project no longer exists.");
    root = projectDir(p.id, p.kind);
  }

  const form = await req.formData();
  const dir = String(form.get("dir") ?? "").replace(/^\/+|\.\.+/g, "");
  const out: { name: string; path: string; size: number }[] = [];

  await runInRootKind(root, kind, async () => {
    for (const f of form.getAll("files")) {
      if (!(f instanceof File)) continue;
      const rel = path
        .join(dir, (form.get("keepPath") === "1" && f.name.includes("/") ? f.name : f.name))
        .split(path.sep)
        .join("/")
        .replace(/\/+/g, "/");
      const buf = Buffer.from(await f.arrayBuffer());
      const size = writeFile(rel, buf);
      out.push({ name: f.name, path: rel, size });
    }
  });

  if (!out.length) return bad("No files received.");
  return json({ files: out });
});
