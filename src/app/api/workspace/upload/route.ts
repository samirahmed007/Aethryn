import { json, bad, wrap } from "@/lib/api";
import { getProject, projectKey } from "@/lib/projects";
import { sessionRootKey } from "@/lib/session-workspace";
import { getStore, cleanRel } from "@/lib/ws-store";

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

  let key: string | null = null;
  if (session) {
    key = sessionRootKey(session);
  } else if (project) {
    const p = await getProject(project);
    if (!p) return bad("That project no longer exists.");
    key = projectKey(p.id, p.kind);
  }
  if (!key) return bad("Choose a project or a session to upload into.");

  const form = await req.formData();
  const dir = String(form.get("dir") ?? "").replace(/^\/+|\.\.+/g, "");
  const out: { name: string; path: string; size: number }[] = [];
  const store = getStore();

  for (const f of form.getAll("files")) {
    if (!(f instanceof File)) continue;
    const rel = cleanRel(`${dir}/${f.name}`);
    if (!rel) continue;
    const buf = Buffer.from(await f.arrayBuffer());
    const size = await store.write(key, rel, buf);
    out.push({ name: f.name, path: rel, size });
  }

  if (!out.length) return bad("No files received.");
  return json({ files: out });
});
