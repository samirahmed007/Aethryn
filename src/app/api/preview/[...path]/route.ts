import fs from "node:fs";
import path from "node:path";
import { mimeFor } from "@/lib/workspace";
import { getProject, projectDir } from "@/lib/projects";
import { sessionRoot } from "@/lib/session-workspace";
import { wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * A tiny static server for the preview panel.
 *
 * The URL carries the folder it serves from – `/api/preview/<kind>/<id>/<file…>` – so every
 * asset a page asks for resolves inside the preview instead of pointing back at the app.
 * HTML gets a `<base>` element so relative links keep working.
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

/** Make sure a path stays inside the folder the preview is allowed to show. */
function within(root: string, rel: string): string | null {
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}

export const GET = wrap(async (_req, params: { path?: string[] }) => {
  const parts = (params.path ?? []).map((p: string) => String(p));
  const kind = parts[0] ?? "project";
  const id = parts[1] ?? "";
  const root = resolveRoot(kind, id);
  if (!root) return new Response("Not found", { status: 404 });

  const rel = parts.slice(2).join("/");
  let abs = within(root, rel || "index.html");
  if (!abs) return new Response("Forbidden", { status: 403 });

  // A directory resolves to its index page.
  try {
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) abs = path.join(abs, "index.html");
  } catch {
    /* fall through to the 404 below */
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return new Response("Not found", { status: 404 });
  }

  const buf = fs.readFileSync(abs);
  const contentType = mimeFor(abs);

  if (contentType === "text/html") {
    const base = `/api/preview/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/`;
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
