import fs from "node:fs";
import path from "node:path";
import { json, bad, wrap } from "@/lib/api";
import * as ws from "@/lib/workspace";
import { bgList, bgLog, bgStop } from "@/lib/workspace";
import { listProjects, workspaceIsEphemeral } from "@/lib/projects";
import { storageBase } from "@/lib/roots";

export const dynamic = "force-dynamic";

/**
 * The workspace root.
 *
 * The root holds the three areas – projects, chat sandboxes and media collections – plus the
 * custom skills folder. The old flat file API still works for anything that lives directly
 * under it.
 */
export const GET = wrap(async (req) => {
  const u = new URL(req.url);
  const action = u.searchParams.get("action") ?? "tree";
  const p = u.searchParams.get("path") ?? "";
  if (action === "read") {
    const r = ws.readText(p);
    return json({ path: p, ...r });
  }
  if (action === "processes") return json(bgList().map((x) => ({ ...x, ...bgLog(x.id, 2000) })));
  if (action === "projects") return json({ projects: await listProjects(), root: storageBase(), ephemeral: workspaceIsEphemeral() });
  return json({ root: ws.WS_ROOT, tree: await ws.treeIn(p, 4), projects: await listProjects(), ephemeral: workspaceIsEphemeral() });
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  switch (b.action) {
    case "write":
      return json({ ok: true, size: ws.writeFile(b.path, b.content ?? "") });
    case "delete":
      ws.removePath(b.path);
      return json({ ok: true });
    case "move":
      ws.movePath(b.from, b.to);
      return json({ ok: true });
    case "mkdir":
      ws.mkdir(b.path);
      return json({ ok: true });
    case "extract":
      return json({ ok: true, files: await ws.extractArchive(b.path, b.dest ?? "") });
    case "archive":
      return json({ ok: true, size: await ws.createArchive(b.paths, b.output) });
    case "stop":
      bgStop(b.id);
      return json({ ok: true });
    case "exists":
      return json({ exists: fs.existsSync(ws.safe(b.path)) });
  }
  return bad("Unknown action.");
});
