/**
 * Finding the page a project should preview.
 *
 * A project can hold several HTML files – an entry page, a template, a page inside a
 * `src/` folder. The preview has to open the right one, and it has to be the same one the
 * bundler picks, so the rule lives in one place both of them use.
 *
 * The order is deliberate:
 *  1. the conventional entry points (`index.html`, then the build outputs),
 *  2. otherwise the *shallowest* HTML file, so a page at the root wins over one buried in a
 *     folder – a project that has both `index.html` and `src/index.html` previews the root,
 *  3. a file called `index.html` anywhere beats a differently named page at the same depth.
 */

/** The entry points that are tried first, in order. */
export const ENTRY_CANDIDATES = [
  "index.html",
  "dist/index.html",
  "build/index.html",
  "out/index.html",
  "public/index.html",
  "src/index.html",
];

/**
 * The HTML file a project should show.
 *
 * Returns an empty string when the project has no page at all.
 */
export function findEntry(paths: string[]): string {
  if (!paths.length) return "";
  const set = new Set(paths);
  for (const c of ENTRY_CANDIDATES) if (set.has(c)) return c;

  const html = paths.filter((p) => /\.html?$/i.test(p));
  if (!html.length) return "";

  const depth = (p: string) => p.split("/").length;
  const isIndex = (p: string) => /(^|\/)index\.html?$/i.test(p);
  html.sort((a, b) => {
    const d = depth(a) - depth(b);
    if (d !== 0) return d;
    const ix = isIndex(a) ? 0 : 1;
    const iy = isIndex(b) ? 0 : 1;
    if (ix !== iy) return ix - iy;
    return a.length - b.length;
  });
  return html[0];
}
