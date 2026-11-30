import fs from "node:fs";
import path from "node:path";
import { safe, zipBuffer, mimeFor, runInRootKind, WS_ROOT } from "@/lib/workspace";
import { getProject, projectDir } from "@/lib/projects";
import { sessionRoot } from "@/lib/session-workspace";

export const dynamic = "force-dynamic";

/**
 * Download a file, a folder as a ZIP, or a whole project.
 *
 * `?root=project:<id>` or `?root=session:<id>` selects the folder; without it the shared
 * workspace root is used.
 */
function resolveRoot(spec?: string | null): { root: string; kind: "project" | "session" | "workspace" } | null {
  if (!spec) return null;
  const [kind, ...rest] = spec.split(":");
  const id = rest.join(":");
  if (!id) return null;
  if (kind === "session") {
    try {
      return { root: sessionRoot(id), kind: "session" };
    } catch {
      return null;
    }
  }
  if (kind === "project") {
    const p = getProject(id);
    if (!p) return null;
    return { root: projectDir(p.id, p.kind), kind: "project" };
  }
  return null;
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  const p = u.searchParams.get("path") ?? "";
  const inline = u.searchParams.get("inline");
  const asZip = u.searchParams.get("zip") === "1";
  const spec = u.searchParams.get("root");
  const sel = resolveRoot(spec);

  const serve = async (root: string) => {
    const abs = safe(p);
    if (!fs.existsSync(abs)) return new Response("Not found", { status: 404 });
    const name = path.basename(abs) || "workspace";
    if (fs.statSync(abs).isDirectory() || asZip) {
      const buf = await zipBuffer([p]);
      const file = name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`;
      return new Response(new Uint8Array(buf), {
        headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${file}"` },
      });
    }
    const buf = fs.readFileSync(abs);
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": mimeFor(name),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/[^\w.\- ]/g, "_")}"`,
      },
    });
  };

  try {
    const root = sel?.root ?? WS_ROOT;
    const kind = sel?.kind === "session" ? "session" : "project";
    return await runInRootKind(root, kind, () => serve(root));
  } catch (e) {
    return new Response((e as Error).message, { status: 400 });
  }
}
