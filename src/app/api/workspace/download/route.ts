import fs from "node:fs";
import path from "node:path";
import { zipBuffer, mimeFor, runInRootKind, WS_ROOT } from "@/lib/workspace";
import { getProject, projectKey } from "@/lib/projects";
import { sessionRootKey } from "@/lib/session-workspace";
import { getStore, cleanRel } from "@/lib/ws-store";
import JSZip from "jszip";

export const dynamic = "force-dynamic";

/**
 * Download a file, a folder as a ZIP, or a whole project.
 *
 * `?root=project:<id>` or `?root=session:<id>` selects the folder; without it the shared
 * workspace root is used.
 */
async function resolveRoot(spec?: string | null): Promise<{ key: string; dir: string; kind: "project" | "session" | "workspace" } | null> {
  if (!spec) return null;
  const [kind, ...rest] = spec.split(":");
  const id = rest.join(":");
  if (!id) return null;
  if (kind === "session") {
    return { key: sessionRootKey(id), dir: path.join(WS_ROOT, "sessions", id), kind: "session" };
  }
  if (kind === "project" || kind === "media") {
    const p = await getProject(id);
    if (!p) return null;
    return { key: projectKey(p.id, p.kind), dir: p.path, kind: "project" };
  }
  return null;
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  const p = u.searchParams.get("path") ?? "";
  const inline = u.searchParams.get("inline");
  const asZip = u.searchParams.get("zip") === "1";
  const spec = u.searchParams.get("root");
  const sel = await resolveRoot(spec);

  try {
    if (!sel) {
      // No folder chosen – serve from the on-disk workspace root.
      const abs = path.join(WS_ROOT, p);
      if (!fs.existsSync(abs)) return new Response("Not found", { status: 404 });
      const name = path.basename(abs) || "workspace";
      if (fs.statSync(abs).isDirectory() || asZip) {
        const buf = await runInRootKind(WS_ROOT, "workspace", () => zipBuffer([p]));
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
    }

    const store = getStore();
    const rel = cleanRel(p);

    if (asZip || !rel) {
      // Pack the whole folder.
      const entries = await store.list(sel.key);
      const zip = new JSZip();
      for (const e of entries) {
        if (e.isDir) continue;
        const buf = await store.read(sel.key, e.path);
        if (buf) zip.file(e.path, buf);
      }
      const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
      const name = (sel.key.split(":")[1] || "workspace").replace(/[^\w.\- ]/g, "_");
      const file = name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`;
      return new Response(new Uint8Array(buf), {
        headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${file}"` },
      });
    }

    const buf = await store.read(sel.key, rel);
    if (!buf) return new Response("Not found", { status: 404 });
    const name = rel.split("/").pop() || "file";
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": mimeFor(name),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/[^\w.\- ]/g, "_")}"`,
      },
    });
  } catch (e) {
    return new Response((e as Error).message, { status: 400 });
  }
}
