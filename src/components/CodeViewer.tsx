"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, FileCode2, RotateCcw, Save } from "lucide-react";
import { tokenize, type TokenKind } from "@/lib/highlight";
import { copyText, downloadBlob } from "@/lib/client";
import { cx } from "./ui";

const KIND_CLASS: Record<TokenKind, string> = {
  plain: "text-[#d7e0ea]",
  comment: "text-[#5f6b7a] italic",
  string: "text-[#9ae6b4]",
  number: "text-[#f0b672]",
  keyword: "text-[#c792ea] font-semibold",
  type: "text-[#82d2ff]",
  fn: "text-[#82d2ff]",
  tag: "text-[#ff8fa3]",
  attr: "text-[#ffcb6b]",
  prop: "text-[#82d2ff]",
  punct: "text-[#7f8b99]",
  boolean: "text-[#ff9cac] font-semibold",
};

const MIME: Record<string, string> = {
  ts: "text/plain", tsx: "text/plain", js: "text/javascript", jsx: "text/javascript", json: "application/json",
  html: "text/html", css: "text/css", md: "text/markdown", py: "text/x-python", sh: "text/x-sh", svg: "image/svg+xml",
};

export type CodeFile = {
  path: string;
  text: string;
  size: number;
  binary?: boolean;
  /** The content the file had when it was opened. */
  original?: string;
};

/**
 * The code panel.
 *
 * A transparent textarea sits on top of the highlighted copy of the same text, so the file can
 * be edited with the keyboard while still being coloured and numbered. Saving is explicit –
 * the button turns into a "changed" badge until the file is written back.
 */
export function CodeViewer({
  file,
  onSave,
  onRevert,
  onChange,
  readOnly,
  saving,
}: {
  file: CodeFile | null;
  onSave?: (path: string, content: string) => Promise<void> | void;
  onRevert?: () => void;
  /** Reports every keystroke, so the panel can keep the edit while the user switches tab. */
  onChange?: (path: string, text: string) => void;
  readOnly?: boolean;
  saving?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  // The draft follows the file that is open. Deferring the reset keeps the update outside
  // the effect body, so opening a file never cascades a second render.
  useEffect(() => {
    const t = setTimeout(() => {
      setDraft(file?.text ?? "");
      setSaved(false);
    }, 0);
    return () => clearTimeout(t);
  }, [file?.path, file?.text]);

  const ext = (file?.path?.split(".").pop() ?? "").toLowerCase();
  const tokens = useMemo(() => (file?.binary ? [] : tokenize(file?.text ?? "", ext)), [file?.text, ext, file?.binary]);

  if (!file) {
    return (
      <div className="grid h-full place-items-center text-center">
        <div>
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-panel2 text-faint"><FileCode2 size={22} /></div>
          <div className="text-[13.5px] font-semibold">No file open</div>
          <div className="mt-1 max-w-xs text-[12px] text-muted">Pick a file in the tree to read it here. Text files can be edited and saved straight away.</div>
        </div>
      </div>
    );
  }

  if (file.binary) {
    return (
      <div className="grid h-full place-items-center text-center">
        <div>
          <div className="text-[13.5px] font-semibold">Binary file</div>
          <div className="mt-1 text-[12px] text-muted">{file.path} · {file.size} bytes</div>
          <a className="btn btn-sm mt-3" href={`/api/workspace/download?path=${encodeURIComponent(file.path)}&inline=1`}><Download size={13} /> Download</a>
        </div>
      </div>
    );
  }

  const dirty = draft !== (file.original ?? file.text);
  const lines = draft.split("\n");

  // Tell the panel what the user typed. The draft itself stays here, so the editor keeps
  // working even when the panel does not listen.
  const report = (text: string) => onChange?.(file.path, text);

  const scrollSync = () => {
    const ta = taRef.current;
    const pre = preRef.current;
    if (!ta || !pre) return;
    pre.scrollTop = ta.scrollTop;
    pre.scrollLeft = ta.scrollLeft;
  };

  const doSave = async () => {
    if (!onSave || !dirty) return;
    await onSave(file.path, draft);
    setSaved(true);
    setTimeout(() => setSaved(false), 1600);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0b0f14]">
      <div className="flex flex-none items-center gap-2 border-b border-white/5 bg-white/[0.03] px-3 py-1.5">
        <FileCode2 size={13} className="flex-none text-faint" />
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted" title={file.path}>{file.path}</span>
        {dirty && <span className="badge badge-amber">modified</span>}
        {saved && !dirty && <span className="flex items-center gap-1 text-[11px] text-accent2"><Check size={12} /> saved</span>}
        {!readOnly && (
          <>
            <button className="btn btn-ghost btn-sm !h-7 !px-2" title="Copy" onClick={async () => { await copyText(draft); setCopied(true); setTimeout(() => setCopied(false), 1400); }}>
              {copied ? <Check size={13} className="text-accent2" /> : <Copy size={13} />}
            </button>
            <button className="btn btn-ghost btn-sm !h-7 !px-2" title="Download" onClick={() => downloadBlob(file.path.split("/").pop()!, draft, MIME[ext] ?? "text/plain")}><Download size={13} /></button>
            {dirty && onRevert && <button className="btn btn-ghost btn-sm !h-7 !px-2" title="Discard changes" onClick={onRevert}><RotateCcw size={13} /></button>}
            <button className="btn btn-primary btn-sm !h-7" disabled={!dirty || saving} onClick={doSave}>
              <Save size={13} /> {saving ? "Saving…" : "Save"}
            </button>
          </>
        )}
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden font-mono text-[12.5px] leading-[1.65]">
        {/* line numbers */}
        <div className="pointer-events-none absolute left-0 top-0 z-10 h-full select-none overflow-hidden border-r border-white/5 bg-[#0b0f14] px-2 pt-3 text-right text-[#3d4855]" style={{ width: `${String(lines.length).length * 8 + 18}px` }}>
          {lines.map((_, i) => <div key={i}>{i + 1}</div>)}
        </div>

        {/* highlighted copy */}
        <pre ref={preRef} className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre p-3 pl-[calc(var(--gut)+12px)]" style={{ ["--gut" as string]: `${String(lines.length).length * 8 + 18}px` }}>
          {tokens.map((t, i) => <span key={i} className={KIND_CLASS[t.k]}>{t.v}</span>)}
          {"\n"}
        </pre>

        {/* the editable layer */}
        <textarea
          ref={taRef}
          spellCheck={false}
          readOnly={readOnly}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            report(e.target.value);
          }}
          onScroll={scrollSync}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); void doSave(); }
            if (e.key === "Tab") {
              e.preventDefault();
              const ta = e.currentTarget;
              const s = ta.selectionStart;
              const en = ta.selectionEnd;
              const next = draft.slice(0, s) + "  " + draft.slice(en);
              setDraft(next);
              requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = s + 2; });
            }
          }}
          className={cx("absolute inset-0 resize-none overflow-auto whitespace-pre bg-transparent p-3 pl-[calc(var(--gut)+12px)] text-transparent caret-[#d7e0ea] outline-none", readOnly && "cursor-default select-text")}
          style={{ ["--gut" as string]: `${String(lines.length).length * 8 + 18}px` }}
        />
      </div>
    </div>
  );
}
