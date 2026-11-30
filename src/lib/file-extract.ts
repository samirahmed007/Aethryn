/**
 * Turning an answer into files.
 *
 * When a model writes code in a plain conversation there is no agent, no sandbox and no file
 * system – the answer is Markdown with fenced code blocks. This module finds those blocks and
 * works out what each one should be called, so the conversation's work can be saved into the
 * workspace as a real project.
 */

export type ExtractedFile = {
  path: string;
  content: string;
  lang: string;
  /** True when the path was decided by us rather than by the model. */
  inferred: boolean;
};

type Block = { lang: string; code: string; path?: string };

/** Pull every fenced code block out of a Markdown answer. */
export function codeBlocks(md: string): Block[] {
  const out: Block[] = [];
  const re = /(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n?\2(?=\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md))) {
    const info = m[3].trim();
    const lang = (info.split(/\s+/)[0] ?? "").replace(/[{}]/g, "").toLowerCase();
    const pm = info.match(/(?:path|file|filename|title)=["']?([^\s"']+)/);
    const code = m[4];
    let path = pm?.[1];
    if (!path) {
      const first = code.split("\n", 1)[0];
      const fm = first.match(/^(?:\/\/|#|<!--|\/\*|--)\s*(?:file(?:name)?|path)\s*:\s*(\S+?)\s*(?:-->|\*\/)?$/i);
      if (fm) path = fm[1];
    }
    out.push({ lang, code, path });
  }
  return out;
}

const EXT: Record<string, string> = {
  javascript: "js", js: "js", jsx: "jsx", typescript: "ts", ts: "ts", tsx: "tsx", python: "py", py: "py",
  html: "html", htm: "html", css: "css", scss: "scss", json: "json", markdown: "md", md: "md",
  bash: "sh", sh: "sh", shell: "sh", zsh: "sh", yaml: "yml", yml: "yml", sql: "sql", java: "java",
  c: "c", cpp: "cpp", csharp: "cs", cs: "cs", go: "go", rust: "rs", rs: "rs", php: "php", ruby: "rb",
  swift: "swift", kotlin: "kt", xml: "xml", svg: "svg", csv: "csv", txt: "txt", toml: "toml", ini: "ini", env: "env",
};

const DEFAULT_NAME: Record<string, string> = {
  html: "index.html", js: "script.js", jsx: "App.jsx", ts: "index.ts", tsx: "App.tsx", py: "main.py",
  css: "styles.css", scss: "styles.scss", json: "data.json", md: "README.md", sh: "script.sh",
  yml: "config.yml", sql: "query.sql", xml: "data.xml", csv: "data.csv", svg: "image.svg",
  txt: "notes.txt", toml: "Cargo.toml", ini: "settings.ini", env: ".env",
};

function extOf(lang: string): string {
  return EXT[lang] ?? "txt";
}

/** A safe relative path – no traversal, no absolute paths, no weird characters. */
export function normalisePath(p: string): string {
  return String(p)
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/")
    .replace(/[<>:"|?*]/g, "-")
    .slice(0, 180);
}

/**
 * Pick a name for a code block that did not say which file it belongs to.
 *
 * The first HTML block becomes the page, later ones become extra pages; the same goes for the
 * other languages, so an answer with three code blocks produces three sensible files instead
 * of three `file-1.txt`.
 */
function inferPath(lang: string, used: Map<string, number>): string {
  const ext = extOf(lang);
  const base = DEFAULT_NAME[ext] ?? `file.${ext}`;
  const n = (used.get(base) ?? 0) + 1;
  used.set(base, n);
  if (n === 1) return base;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const suffix = dot > 0 ? base.slice(dot) : "";
  return `${stem}-${n}${suffix}`;
}

/**
 * The files an answer produced.
 *
 * A block that names its file is used as it is. Everything else is named by its language. When
 * the same path shows up twice the later version wins – models normally show the finished file
 * after an intermediate one.
 */
export function extractFiles(md: string): ExtractedFile[] {
  const blocks = codeBlocks(md);
  const used = new Map<string, number>();
  const out = new Map<string, ExtractedFile>();

  for (const b of blocks) {
    const lang = b.lang || "txt";
    const ext = extOf(lang);
    const explicit = b.path ? normalisePath(b.path) : "";
    let path = explicit;
    let inferred = true;
    if (!path) {
      path = inferPath(lang, used);
    } else {
      inferred = false;
      // Keep the extension the model may have forgotten.
      if (!path.includes(".") && ext !== "txt") path = `${path}.${ext}`;
    }
    if (!path) continue;
    out.set(path, { path, content: b.code, lang, inferred });
  }
  return [...out.values()];
}

/** The plain-language summary shown before anything is written. */
export function describeFiles(files: ExtractedFile[]): string {
  if (!files.length) return "No files were found in this answer.";
  const named = files.filter((f) => !f.inferred).length;
  return named
    ? `${files.length} file${files.length > 1 ? "s" : ""} – ${named} named by the model, the rest named by their type.`
    : `${files.length} file${files.length > 1 ? "s" : ""}, named after the kind of code they contain.`;
}
