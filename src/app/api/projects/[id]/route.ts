import { json, bad, wrap } from "@/lib/api";
import {
  getProject,
  renameProject,
  deleteProject,
  projectTree,
  projectFile,
  projectWrite,
  projectDelete,
  projectMkdir,
  projectMove,
} from "@/lib/projects";

export const dynamic = "force-dynamic";

export const GET = wrap(async (req, params) => {
  const u = new URL(req.url);
  const id = String(params.id ?? u.searchParams.get("id") ?? "");
  const p = await getProject(id);
  if (!p) return json({ project: null, tree: [] }, 404);

  const file = u.searchParams.get("file");
  if (file) {
    try {
      const r = await projectFile(p.id, file);
      return json({ project: p, path: r.path, text: r.text, size: r.size, binary: r.binary });
    } catch {
      return json({ project: p, path: file, text: "", size: 0, binary: false, missing: true }, 404);
    }
  }
  return json({ project: p, tree: await projectTree(p.id) });
});

export const PATCH = wrap(async (req, params) => {
  const b = await req.json();
  const id = String(params.id ?? b.id ?? "");
  if (!id) return bad("A project id is required.");
  const p = b.action === "rename" ? await renameProject(id, String(b.name ?? "")) : await getProject(id);
  if (!p) return json({ error: "That project no longer exists." }, 404);
  return json({ project: p });
});

export const DELETE = wrap(async (_req, params) => {
  const id = String(params.id ?? "");
  const p = await getProject(id);
  if (!p) return json({ error: "That project no longer exists." }, 404);
  const ok = await deleteProject(id);
  return json({ ok });
});

export const POST = wrap(async (req, params) => {
  const b = await req.json();
  const id = String(params.id ?? b.id ?? "");
  if (!(await getProject(id))) return json({ error: "That project no longer exists." }, 404);
  const action = String(b.action ?? "");

  switch (action) {
    case "write":
      if (!b.path) return bad("A file path is required.");
      await projectWrite(id, String(b.path), String(b.content ?? ""), !!b.append);
      return json({ ok: true });
    case "delete":
      if (!b.path) return bad("A file path is required.");
      await projectDelete(id, String(b.path));
      return json({ ok: true });
    case "mkdir":
      if (!b.path) return bad("A folder path is required.");
      await projectMkdir(id, String(b.path));
      return json({ ok: true });
    case "move":
      if (!b.from || !b.to) return bad("Both a source and a destination are required.");
      await projectMove(id, String(b.from), String(b.to));
      return json({ ok: true });
  }
  return bad("Unknown action.");
});
