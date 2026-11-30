import { getStore, type WorkspaceStore } from "./ws-store";
import { mimeFor } from "./workspace";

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

/** The file the preview should open for a project, in the order they are looked for. */
export const ENTRY_CANDIDATES = [
  "index.html",
  "dist/index.html",
  "build/index.html",
  "out/index.html",
  "public/index.html",
  "src/index.html",
];

/** Find the entry page among a list of file paths. */
export function findEntry(paths: string[]): string | null {
  const set = new Set(paths);
  for (const c of ENTRY_CANDIDATES) if (set.has(c)) return c;
  return paths.find((p) => p.endsWith(".html")) ?? null;
}

/** Resolve a relative reference against the folder of the page that uses it. */
function resolveRef(baseDir: string, ref: string): string {
  const clean = ref.split("?")[0].split("#")[0];
  if (!clean) return "";
  if (clean.startsWith("/")) return clean.replace(/^\/+/, "");
  const parts = baseDir ? baseDir.split("/").filter(Boolean) : [];
  for (const seg of clean.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** Read an attribute value, quoted or not. */
function attr(tag: string, name: string): string | undefined {
  // The backslashes have to survive the template literal, otherwise `\s` collapses to `s`.
  const re = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = tag.match(re);
  if (!m) return undefined;
  return (m[1] ?? m[2] ?? m[3] ?? "").trim() || undefined;
}

/**
 * Inline everything a page needs so it can be opened on its own.
 *
 * Works against the workspace store, so it behaves the same whether the files are on disk or
 * in the database.
 */
export async function inlineFromStore(rootKey: string, entryRel: string, store: WorkspaceStore = getStore()): Promise<string> {
  const raw = await store.read(rootKey, entryRel);
  if (!raw) throw new Error(`'${entryRel}' does not exist.`);
  let html = raw.toString("utf8");
  const baseDir = entryRel.includes("/") ? entryRel.slice(0, entryRel.lastIndexOf("/")) : "";

  // Every replacement is asynchronous, so each one leaves a placeholder behind and the
  // promises are resolved together at the end.
  const pending: Promise<string | null>[] = [];
  let out = html;

  // Stylesheets.
  out = out.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = attr(tag, "href");
    if (!href || /^(https?:)?\/\//i.test(href) || href.startsWith("data:")) return tag;
    const target = resolveRef(baseDir, href);
    if (!target) return tag;
    pending.push(
      store
        .read(rootKey, target)
        .then((buf) => {
          if (!buf || buf.length > MAX_INLINE) return null;
          return `<style data-inlined-from="${href}">\n${buf.toString("utf8")}\n</style>`;
        })
        .catch(() => null),
    );
    return `<!--inline:${pending.length - 1}-->`;
  });

  // Scripts.
  const scriptPending: Promise<string | null>[] = [];
  out = out.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (tag, attrs: string) => {
    const src = attr(attrs, "src");
    if (!src || /^(https?:)?\/\//i.test(src) || src.startsWith("data:")) return tag;
    const target = resolveRef(baseDir, src);
    if (!target) return tag;
    scriptPending.push(
      store
        .read(rootKey, target)
        .then((buf) => {
          if (!buf || buf.length > MAX_INLINE) return null;
          return `<script data-inlined-from="${src}">\n${buf.toString("utf8")}\n</script>`;
        })
        .catch(() => null),
    );
    return `<!--inline-script:${scriptPending.length - 1}-->`;
  });

  // Images.
  const imagePending: Promise<string | null>[] = [];
  out = out.replace(/(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (tag, which: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
    const url = (dq ?? sq ?? bare ?? "").trim();
    if (!url) return tag;
    if (/^(https?:|data:|#|mailto:|tel:|blob:|\/\/)/i.test(url)) return tag;
    const ext = url.split("?")[0].split("#")[0].split(".").pop()?.toLowerCase() ?? "";
    if (!MIME_EXT[ext] || !MIME_EXT[ext].startsWith("image/")) return tag;
    const target = resolveRef(baseDir, url);
    if (!target) return tag;
    imagePending.push(
      store
        .read(rootKey, target)
        .then((buf) => {
          if (!buf || buf.length > MAX_INLINE) return null;
          return `${which}="data:${mimeFor(target)};base64,${buf.toString("base64")}"`;
        })
        .catch(() => null),
    );
    return `<!--inline-img:${imagePending.length - 1}-->`;
  });

  // Resolve every placeholder.
  const all = [...pending, ...scriptPending, ...imagePending];
  const resolved = await Promise.all(all);
  let result = out;
  result = result.replace(/<!--inline:(\d+)-->/g, (_m, i) => resolved[Number(i)] ?? "");
  result = result.replace(/<!--inline-script:(\d+)-->/g, (_m, i) => resolved[pending.length + Number(i)] ?? "");
  result = result.replace(/<!--inline-img:(\d+)-->/g, (_m, i) => resolved[pending.length + scriptPending.length + Number(i)] ?? "");
  return result;
}

/** The files a bundle still refers to and therefore has to travel with. */
export async function bundleAssets(rootKey: string, entryRel: string, html: string, store: WorkspaceStore = getStore()): Promise<string[]> {
  const baseDir = entryRel.includes("/") ? entryRel.slice(0, entryRel.lastIndexOf("/")) : "";
  const out: string[] = [];
  const re = /(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const url = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (/^(https?:|data:|#|mailto:|tel:|blob:|\/\/)/i.test(url)) continue;
    const target = resolveRef(baseDir, url);
    if (!target || out.includes(target)) continue;
    if (await store.exists(rootKey, target)) out.push(target);
  }
  return out;
}
