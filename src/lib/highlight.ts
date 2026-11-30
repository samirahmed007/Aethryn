/**
 * A small, dependency-free syntax highlighter.
 *
 * It is not a parser – it is a fast tokenizer that recognises the parts of a language you
 * actually look at: comments, strings, numbers, keywords, and calls. That is enough to make
 * a code panel readable without pulling in a megabyte of grammar definitions.
 */

export type TokenKind =
  | "plain"
  | "comment"
  | "string"
  | "number"
  | "keyword"
  | "type"
  | "fn"
  | "tag"
  | "attr"
  | "prop"
  | "punct"
  | "boolean";

export type Token = { k: TokenKind; v: string };

const JS_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum", "export", "extends",
  "finally", "for", "from", "function", "get", "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "of", "private", "protected", "public",
  "readonly", "return", "satisfies", "set", "static", "super", "switch", "this", "throw", "try", "type", "typeof", "var", "void", "while", "with", "yield",
]);
const TS_KEYWORDS = new Set([...JS_KEYWORDS, "abstract", "declare", "enum", "implements", "infer", "is", "keyof", "namespace", "never", "override", "readonly", "unknown", "keyof"]);
const PY_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in",
  "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
]);
const SH_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "do", "done", "case", "esac", "function", "return", "export", "local", "echo", "cd", "npm", "npx", "node", "git",
]);
const SQL_KEYWORDS = new Set([
  "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create", "table", "alter", "add", "drop", "index", "join", "left", "right", "inner",
  "outer", "on", "group", "by", "order", "having", "limit", "offset", "as", "and", "or", "not", "null", "primary", "key", "foreign", "references", "default",
]);
const CSS_PROPS = new Set([
  "color", "background", "background-color", "background-image", "border", "border-radius", "margin", "padding", "width", "height", "display", "position",
  "top", "left", "right", "bottom", "flex", "grid", "gap", "align-items", "justify-content", "font", "font-size", "font-weight", "line-height", "opacity",
  "transition", "transform", "box-shadow", "overflow", "z-index", "content", "cursor", "pointer-events", "animation", "visibility",
]);

const JS_TYPES = new Set([
  "string", "number", "boolean", "any", "unknown", "never", "object", "symbol", "bigint", "null", "undefined", "true", "false", "Array", "Object", "String", "Number",
  "Boolean", "Promise", "Map", "Set", "Date", "RegExp", "Error",
]);

type Lang = "js" | "ts" | "py" | "sh" | "sql" | "html" | "css" | "json" | "md" | "generic";

function langOf(ext: string): Lang {
  const e = ext.toLowerCase();
  if (["ts", "tsx", "mts", "cts"].includes(e)) return "ts";
  if (["js", "jsx", "mjs", "cjs"].includes(e)) return "js";
  if (["py", "pyw"].includes(e)) return "py";
  if (["sh", "bash", "zsh", "ps1"].includes(e)) return "sh";
  if (["sql"].includes(e)) return "sql";
  if (["html", "htm", "vue", "svelte", "astro", "xml", "svg"].includes(e)) return "html";
  if (["css", "scss", "less"].includes(e)) return "css";
  if (["json", "jsonc"].includes(e)) return "json";
  if (["md", "mdx"].includes(e)) return "md";
  return "generic";
}

const COMMENT_RULES: Record<Lang, RegExp> = {
  js: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
  ts: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
  py: /#[^\n]*/g,
  sh: /#[^\n]*/g,
  sql: /--[^\n]*/g,
  html: /<!--[\s\S]*?-->/g,
  css: /\/\*[\s\S]*?\*\//g,
  json: /^\s*\/\/[^\n]*/gm,
  md: /^\s*>[^\n]*/gm,
  generic: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
};

const STRING_RULE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
const NUMBER_RULE = /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/g;

function keywordsFor(lang: Lang): Set<string> {
  switch (lang) {
    case "ts":
      return TS_KEYWORDS;
    case "js":
      return JS_KEYWORDS;
    case "py":
      return PY_KEYWORDS;
    case "sh":
      return SH_KEYWORDS;
    case "sql":
      return SQL_KEYWORDS;
    default:
      return JS_KEYWORDS;
  }
}

/** Split source text into tokens. */
export function tokenize(code: string, ext: string): Token[] {
  const lang = langOf(ext);
  if (lang === "html") return tokenizeHtml(code);
  if (lang === "css") return tokenizeCss(code);
  if (lang === "md") return tokenizeMarkdown(code);

  const tokens: Token[] = [];
  const comments = COMMENT_RULES[lang];
  const strings = [...code.matchAll(STRING_RULE)];
  const numbers = [...code.matchAll(NUMBER_RULE)];
  const kw = keywordsFor(lang);

  // Mark the ranges that belong to comments and strings so the rest stays plain text.
  type Span = { s: number; e: number; k: TokenKind };
  const marks: Span[] = [];
  for (const m of code.matchAll(comments)) marks.push({ s: m.index!, e: m.index! + m[0].length, k: "comment" });
  for (const m of strings) marks.push({ s: m.index!, e: m.index! + m[0].length, k: "string" });

  const inMark = (i: number) => marks.find((m) => i >= m.s && i < m.e);

  let plain = "";
  const flush = () => {
    if (!plain) return;
    // Split the plain run into keywords, numbers, calls and the rest.
    const re = /([A-Za-z_$][\w$]*)|([^\sA-Za-z_$\d]+)|(\d+(?:\.\d+)?)/g;
    let m: RegExpExecArray | null;
    let last = 0;
    while ((m = re.exec(plain))) {
      if (m.index > last) tokens.push({ k: "plain", v: plain.slice(last, m.index) });
      last = re.lastIndex;
      const word = m[1];
      if (word) {
        if (kw.has(word)) tokens.push({ k: "keyword", v: word });
        else if (lang === "ts" && JS_TYPES.has(word)) tokens.push({ k: "type", v: word });
        else if (lang === "ts" && /^[A-Z]/.test(word)) tokens.push({ k: "type", v: word });
        else if (word === "true" || word === "false" || word === "null" || word === "undefined") tokens.push({ k: "boolean", v: word });
        else {
          const after = plain.slice(re.lastIndex);
          if (/^\s*\(/.test(after)) tokens.push({ k: "fn", v: word });
          else tokens.push({ k: "plain", v: word });
        }
      } else if (m[2]) tokens.push({ k: "punct", v: m[2] });
      else if (m[3]) tokens.push({ k: "number", v: m[3] });
    }
    if (last < plain.length) tokens.push({ k: "plain", v: plain.slice(last) });
    plain = "";
  };

  let i = 0;
  while (i < code.length) {
    const mark = inMark(i);
    if (mark) {
      flush();
      tokens.push({ k: mark.k, v: code.slice(mark.s, mark.e) });
      i = mark.e;
      continue;
    }
    const num = numbers.find((m) => m.index === i);
    if (num) {
      plain += num[0];
      i += num[0].length;
      continue;
    }
    plain += code[i];
    i++;
  }
  flush();
  return tokens;
}

function tokenizeHtml(code: string): Token[] {
  const tokens: Token[] = [];
  const re = /<!--[\s\S]*?-->|<\/?[A-Za-z][\w:-]*|\/>|[A-Za-z_:][\w:.-]*(?==)|=|"[^"]*"|'[^']*'|[^<]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const v = m[0];
    if (v.startsWith("<!--")) tokens.push({ k: "comment", v });
    else if (v.startsWith("</")) tokens.push({ k: "tag", v });
    else if (v.startsWith("<")) tokens.push({ k: "tag", v });
    else if (v.startsWith("/>")) tokens.push({ k: "tag", v });
    else if (m[0].endsWith("=") || (m.index + v.length < code.length && code[m.index + v.length] === "=" && /^[A-Za-z_:][\w:.-]*$/.test(v))) tokens.push({ k: "attr", v });
    else if (v.startsWith('"') || v.startsWith("'")) tokens.push({ k: "string", v });
    else tokens.push({ k: "plain", v });
  }
  return tokens;
}

function tokenizeCss(code: string): Token[] {
  const tokens: Token[] = [];
  const re = /\/\*[\s\S]*?\*\/|"[^"]*"|'[^']*'|[.#]?[-\w]+(?=\s*\{)|[-\w]+(?=\s*:)|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|fr|deg)\b|\.[-\w]+|:{1,2}[-\w]+|[{}();:,]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const v = m[0];
    if (v.startsWith("/*")) tokens.push({ k: "comment", v });
    else if (v.startsWith('"') || v.startsWith("'")) tokens.push({ k: "string", v });
    else if (v.startsWith("#")) tokens.push({ k: "number", v });
    else if (v.startsWith(".") || v.startsWith(":")) tokens.push({ k: "type", v });
    else if (/^[-\w]+$/.test(v) && CSS_PROPS.has(v)) tokens.push({ k: "prop", v });
    else if (/^[-\w]+$/.test(v)) tokens.push({ k: "fn", v });
    else tokens.push({ k: "punct", v });
  }
  return tokens;
}

function tokenizeMarkdown(code: string): Token[] {
  const tokens: Token[] = [];
  for (const line of code.split("\n")) {
    const h = line.match(/^(#{1,6}\s+.*)$/);
    const bold = line.match(/^(\s*)(\*\*.+?\*\*|__.+?__)(.*)$/);
    const code = line.match(/^(\s*)(`[^`]+`)(.*)$/);
    const li = line.match(/^(\s*)([-*+]|\d+\.)\s/);
    if (h) tokens.push({ k: "keyword", v: h[1] });
    else if (bold) {
      tokens.push({ k: "plain", v: bold[1] });
      tokens.push({ k: "type", v: bold[2] });
      if (bold[3]) tokens.push({ k: "plain", v: bold[3] });
    } else if (code) {
      tokens.push({ k: "plain", v: code[1] });
      tokens.push({ k: "string", v: code[2] });
      if (code[3]) tokens.push({ k: "plain", v: code[3] });
    } else if (li) {
      tokens.push({ k: "plain", v: li[1] });
      tokens.push({ k: "type", v: li[2] });
    } else tokens.push({ k: "plain", v: line });
    tokens.push({ k: "plain", v: "\n" });
  }
  return tokens;
}
