import fs from "node:fs";
import path from "node:path";
import { safe, mimeFor } from "./workspace";

/**
 * Static bundling.
 *
 * Turns a small web project into one self-contained HTML file: every stylesheet, script and
 * image is inlined. The result opens from disk with no server, works offline, and is the
 * most reliable way to publish a page the agent built.
 *
 * It is deliberately conservative – if something cannot be inlined safely it is left as a
 * relative reference rather than producing a broken file.
 */

const MAX_INLINE = 4 * 1024 * 1024;

function readIfSmall(abs: string): Buffer | null {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_INLINE) return null;
    return fs.readFileSync(abs);
  } catch {
    return null;
  }
}

const MIME_EXT: Record<string, string> = {
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

function dataUri(abs: string, mime: string): string | null {
  const buf = readIfSmall(abs);
  if (!buf) return null;
  return `data:${mime};base64,${buf.toString("base64")}`;
}

/** The file the preview should open for a project directory. */
export const ENTRY_CANDIDATES = [
  "index.html",
  "dist/index.html",
  "build/index.html",
  "out/index.html",
  "public/index.html",
  "src/index.html",
];

export function findEntry(dir: string): string | null {
  for (const c of ENTRY_CANDIDATES) {
    try {
      if (fs.existsSync(path.join(dir, c)) && fs.statSync(path.join(dir, c)).isFile()) return c;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/**
 * Inline everything a page needs so it can be opened on its own.
 *
 * Returns the rewritten HTML. Local references that cannot be inlined are left untouched.
 */
export function inlineHtml(root: string, entryRel: string): string {
  const abs = safe(entryRel);
  let html = fs.readFileSync(abs, "utf8");
  const baseDir = path.dirname(abs);

  // Stylesheets.
  html = html.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (!href || /^(https?:)?\/\//i.test(href) || href.startsWith("data:")) return tag;
    const target = path.resolve(baseDir, href);
    const buf = readIfSmall(target);
    if (!buf) return tag;
    return `<style data-inlined-from="${href}">\n${buf.toString("utf8")}\n</style>`;
  });

  // Fonts and other binary assets referenced from CSS are not inlined – browsers resolve them
  // relative to the document, which keeps the export honest.

  // Scripts.
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (tag, attrs: string, body: string) => {
    const src = attrs.match(/src=["']([^"']+)["']/i)?.[1];
    if (!src || /^(https?:)?\/\//i.test(src) || src.startsWith("data:")) return tag;
    if (!/<script\b[^>]*\bsrc=/i.test(tag)) return tag; // inline script – leave as it is
    const target = path.resolve(baseDir, src);
    const buf = readIfSmall(target);
    if (!buf) return tag;
    return `<script data-inlined-from="${src}">\n${buf.toString("utf8")}\n</script>`;
  });

  // Images.
  html = html.replace(/(src|href)=["']([^"']+)["']/gi, (tag, attr: string, url: string) => {
    if (/^(https?:|data:|#|mailto:|tel:|blob:|\/\/)/i.test(url)) return tag;
    const ext = url.split("?")[0].split("#")[0].split(".").pop()?.toLowerCase() ?? "";
    if (!MIME_EXT[ext] || !MIME_EXT[ext].startsWith("image/")) return tag;
    const target = path.resolve(baseDir, url.split("?")[0].split("#")[0]);
    const uri = dataUri(target, mimeFor(target));
    if (!uri) return tag;
    return `${attr}="${uri}"`;
  });

  return html;
}

/** Copy a project into a single-file HTML document plus any files that could not be inlined. */
export function buildStaticBundle(root: string): { html: string; entry: string; assets: string[] } {
  const entry = findEntry(root);
  if (!entry) throw new Error("No HTML entry point was found (index.html).");
  const html = inlineHtml(root, entry);
  const abs = safe(entry);
  const baseDir = path.dirname(abs);
  // Anything still referenced relatively has to travel with the bundle.
  const assets: string[] = [];
  const re = /(?:src|href)=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const url = m[1];
    if (/^(https?:|data:|#|mailto:|tel:|blob:|\/\/)/i.test(url)) continue;
    const target = path.resolve(baseDir, url.split("?")[0].split("#")[0]);
    if (!target.startsWith(root)) continue;
    const rel = path.relative(root, target).split(path.sep).join("/");
    if (!rel || assets.includes(rel)) continue;
    if (fs.existsSync(target)) assets.push(rel);
  }
  return { html, entry, assets };
}
