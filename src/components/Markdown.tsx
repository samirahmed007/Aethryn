"use client";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy, Download, Eye, Code2, WrapText, FileText, Maximize2 } from "lucide-react";
import { Chevrons } from "./icons";
import "highlight.js/styles/github-dark.css";
import { copyText, downloadBlob } from "@/lib/client";
import { cx } from "./ui";

const EXT: Record<string, string> = {
  javascript: "js", js: "js", jsx: "jsx", typescript: "ts", ts: "ts", tsx: "tsx", python: "py", py: "py", html: "html", css: "css", scss: "scss", json: "json", markdown: "md", md: "md",
  bash: "sh", sh: "sh", shell: "sh", zsh: "sh", yaml: "yml", yml: "yml", sql: "sql", java: "java", c: "c", cpp: "cpp", "c++": "cpp", csharp: "cs", cs: "cs", go: "go", rust: "rs", rs: "rs",
  php: "php", ruby: "rb", rb: "rb", swift: "swift", kotlin: "kt", xml: "xml", svg: "svg", csv: "csv", dockerfile: "Dockerfile", toml: "toml", ini: "ini", powershell: "ps1", ps1: "ps1",
  mermaid: "mmd", latex: "tex", tex: "tex", r: "r", lua: "lua", dart: "dart", scala: "scala", vue: "vue", svelte: "svelte", diff: "diff", text: "txt", txt: "txt", plaintext: "txt", graphql: "graphql", makefile: "mk",
};
const MIME: Record<string, string> = { html: "text/html", svg: "image/svg+xml", json: "application/json", md: "text/markdown", csv: "text/csv", css: "text/css", js: "text/javascript", xml: "application/xml" };
export const extFor = (lang: string) => EXT[lang.toLowerCase()] ?? (lang && /^[a-z0-9]{1,5}$/i.test(lang) ? lang.toLowerCase() : "txt");

export type CodeBlockInfo = { lang: string; code: string; path?: string };

export function extractCodeBlocks(md: string): CodeBlockInfo[] {
  const out: CodeBlockInfo[] = [];
  const re = /(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n?\2(?=\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md))) {
    const info = m[3].trim();
    const lang = info.split(/\s+/)[0]?.replace(/[{}]/g, "") ?? "";
    const pm = info.match(/(?:path|file|filename|title)=["']?([^\s"']+)/);
    let path = pm?.[1];
    const code = m[4];
    if (!path) {
      const first = code.split("\n", 1)[0];
      const fm = first.match(/^(?:\/\/|#|<!--|\/\*|--)\s*(?:file(?:name)?|path)\s*:\s*(\S+?)\s*(?:-->|\*\/)?$/i);
      if (fm) path = fm[1];
    }
    out.push({ lang, code, path });
  }
  return out;
}

export async function zipBlocks(blocks: CodeBlockInfo[], name = "code-files") {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const used = new Set<string>();
  blocks.forEach((b, i) => {
    let p = (b.path ?? `file-${i + 1}.${extFor(b.lang)}`).replace(/^\/+/, "");
    while (used.has(p)) p = p.replace(/(\.[^./]+)?$/, `-${i + 1}$1`);
    used.add(p);
    zip.file(p, b.code);
  });
  downloadBlob(`${name}.zip`, await zip.generateAsync({ type: "blob", compression: "DEFLATE" }), "application/zip");
}

function nodeText(n: unknown): string {
  const x = n as { type?: string; value?: string; children?: unknown[] };
  if (!x) return "";
  if (x.type === "text") return x.value ?? "";
  return (x.children ?? []).map(nodeText).join("");
}

function Mermaid({ code }: { code: string }) {
  const [svg, setSvg] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const mm = (await import("mermaid")).default;
        mm.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
        const { svg } = await mm.render("mmd" + Math.random().toString(36).slice(2), code);
        if (!dead) { setSvg(svg); setErr(""); }
      } catch (e) {
        if (!dead) setErr((e as Error).message.slice(0, 300));
      }
    })();
    return () => { dead = true; };
  }, [code]);
  if (err) return <div className="p-4 text-[12px] text-danger">Diagram error: {err}</div>;
  return <div className="flex justify-center overflow-auto bg-white/5 p-4" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function Preview({ lang, code }: { lang: string; code: string }) {
  const l = lang.toLowerCase();
  const [h, setH] = useState(420);
  if (l === "mermaid") return <Mermaid code={code} />;
  if (l === "markdown" || l === "md") return <div className="p-4"><Markdown text={code} /></div>;
  if (l === "csv") {
    const rows = code.trim().split("\n").map((r) => r.split(","));
    return <div className="max-h-[420px] overflow-auto p-3"><table className="w-full text-[12px]"><tbody>{rows.map((r, i) => <tr key={i} className={i === 0 ? "font-semibold" : ""}>{r.map((c, j) => <td key={j} className="border-b border-line px-2 py-1">{c}</td>)}</tr>)}</tbody></table></div>;
  }
  const doc = l === "svg" ? `<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${code}</body>` : code;
  return (
    <div>
      <iframe title="preview" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcDoc={doc} className="w-full bg-white" style={{ height: h }} />
      <div className="flex justify-end gap-2 p-1.5"><button className="btn btn-sm btn-ghost" onClick={() => setH(h + 240)}><Chevrons dir="up" size={13} /> Taller</button>
        <button className="btn btn-sm btn-ghost" onClick={() => { const w = window.open("", "_blank"); if (w) { w.document.write(doc); w.document.close(); } }}><Maximize2 size={12} /> Open in tab</button></div>
    </div>
  );
}

const PREVIEWABLE = new Set(["html", "svg", "mermaid", "markdown", "md", "csv"]);

function CodeBlock({ lang, raw, meta, children }: { lang: string; raw: string; meta: string; children: ReactNode }) {
  const [copied, setCopied] = useState<"" | "plain" | "md">("");
  const [wrap, setWrap] = useState(false);
  const [view, setView] = useState<"code" | "preview">(lang === "mermaid" ? "preview" : "code");
  const [expanded, setExpanded] = useState(false);
  const path = meta.match(/(?:path|file|filename|title)=["']?([^\s"']+)/)?.[1];
  const lines = raw.split("\n").length;
  const long = lines > 40;
  const ext = extFor(lang);
  const fname = path ? path.split("/").pop()! : `code.${ext}`;
  const canPrev = PREVIEWABLE.has(lang.toLowerCase());
  const doCopy = async (kind: "plain" | "md") => {
    await copyText(kind === "plain" ? raw : "```" + lang + "\n" + raw + "\n```");
    setCopied(kind);
    setTimeout(() => setCopied(""), 1400);
  };
  return (
    <div className="codeblock group my-3 overflow-hidden rounded-2xl bg-[#0b0f14] ring-1 ring-white/10">
      <div className="flex items-center gap-2 bg-white/[0.04] px-3 py-1.5">
        <FileText size={13} className="flex-none text-faint" />
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted">{path ?? (lang || "text")}<span className="ml-2 text-faint">{lines} lines</span></span>
        {canPrev && (
          <div className="flex rounded-lg bg-black/30 p-0.5">
            <button className={cx("flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold", view === "code" ? "bg-white/10 text-white" : "text-muted")} onClick={() => setView("code")}><Code2 size={12} /> Code</button>
            <button className={cx("flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold", view === "preview" ? "bg-accent text-white" : "text-muted")} onClick={() => setView("preview")}><Eye size={12} /> Preview</button>
          </div>
        )}
        <button className="btn btn-ghost btn-sm !h-7 !px-2 text-muted" title="Wrap lines" onClick={() => setWrap(!wrap)}><WrapText size={13} className={wrap ? "text-accent2" : ""} /></button>
        <button className="btn btn-ghost btn-sm !h-7 !px-2 text-muted" title="Copy as plain text" onClick={() => doCopy("plain")}>{copied === "plain" ? <Check size={13} className="text-accent2" /> : <Copy size={13} />}<span className="hidden sm:inline">Copy</span></button>
        <button className="btn btn-ghost btn-sm !h-7 !px-2 text-muted" title="Copy as Markdown" onClick={() => doCopy("md")}>{copied === "md" ? <Check size={13} className="text-accent2" /> : <span className="font-mono text-[10px] font-bold">MD</span>}</button>
        <button className="btn btn-ghost btn-sm !h-7 !px-2 text-muted" title={`Download ${fname}`} onClick={() => downloadBlob(fname, raw, MIME[ext] ?? "text/plain")}><Download size={13} /></button>
      </div>
      {view === "preview" && canPrev ? <Preview lang={lang} code={raw} /> : (
        <div className={cx("relative", long && !expanded && "max-h-[560px] overflow-hidden")}>
          <pre className={cx(wrap && "!whitespace-pre-wrap !break-words")}>{children}</pre>
          {long && !expanded && <div className="absolute inset-x-0 bottom-0 flex h-24 items-end justify-center bg-gradient-to-t from-[#0b0f14] to-transparent pb-3"><button className="btn btn-sm" onClick={() => setExpanded(true)}><Chevrons dir="down" size={13} /> Show all {lines} lines</button></div>}
        </div>
      )}
    </div>
  );
}

function MarkdownBase({ text, streaming }: { text: string; streaming?: boolean }) {
  const comps = useMemo(
    () => ({
      pre: ({ node, children }: { node?: unknown; children?: ReactNode }) => {
        const code = (node as { children?: { properties?: { className?: string[] }; data?: { meta?: string } }[] })?.children?.[0];
        const cls = (code?.properties?.className ?? []).find((c) => c.startsWith("language-"));
        const lang = cls ? cls.slice(9) : "";
        return <CodeBlock lang={lang} raw={nodeText(node).replace(/\n$/, "")} meta={code?.data?.meta ?? ""}>{children}</CodeBlock>;
      },
      a: ({ href, children }: { href?: string; children?: ReactNode }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
    }),
    [],
  );
  const clean = text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, "");
  return (
    <div className={cx("md", streaming && "streaming")}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]} components={comps as never}>
        {clean}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownBase);
