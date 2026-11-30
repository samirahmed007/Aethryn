import { getProject, projectKey } from "@/lib/projects";
import { sessionRootKey } from "@/lib/session-workspace";
import { getStore, cleanRel } from "@/lib/ws-store";
import { mimeFor } from "@/lib/workspace";
import { wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * A tiny static server for the preview panel.
 *
 * The URL carries the folder it serves from – `/api/preview/<kind>/<id>/<file…>` – so every
 * asset a page asks for resolves inside the preview instead of pointing back at the app.
 * HTML gets a `<base>` element so relative links keep working.
 */

async function resolveRootKey(kind: string, id: string): Promise<string | null> {
  if (!id) return null;
  if (kind === "session") return sessionRootKey(id);
  if (kind === "local") return `local:${id}`;
  const p = await getProject(id);
  return p ? projectKey(p.id, p.kind) : null;
}

export const GET = wrap(async (_req, params: { path?: string[] }) => {
  const parts = (params.path ?? []).map((p: string) => String(p));
  const kind = parts[0] ?? "project";
  const id = parts[1] ?? "";
  const rootKey = await resolveRootKey(kind, id);
  if (!rootKey) return new Response("Not found", { status: 404 });

  const rel = cleanRel(parts.slice(2).join("/")) || "index.html";
  const buf = await getStore().read(rootKey, rel);
  if (!buf) return new Response("Not found", { status: 404 });

  const contentType = mimeFor(rel);

  if (contentType === "text/html") {
    // The base element has to point at the folder the page lives in, not at the root of the
    // project. Otherwise a stylesheet referenced as "style.css" is looked up one level too
    // high and the page renders unstyled.
    const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const base = `/api/preview/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/${folder ? folder.split("/").map(encodeURIComponent).join("/") + "/" : ""}`;
    const html = buf.toString("utf8").replace(/<head>/i, `<head><base href="${base}">`);
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-frame-options": "SAMEORIGIN",
      },
    });
  }

  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": contentType,
      "cache-control": "no-store",
      "x-frame-options": "SAMEORIGIN",
    },
  });
});
