"use client";
import { useState } from "react";
import { FileCode2, FolderOpen, Save, Sparkles } from "lucide-react";
import { Modal } from "./ui";
import { extractFiles } from "@/lib/file-extract";

export type SaveRow = { path: string; content: string; lang: string; inferred: boolean; on: boolean };

/**
 * The "save what the assistant wrote" sheet.
 *
 * Nothing is written until the user has seen exactly which files will appear and where they
 * will land. Names can be corrected before saving, and any file can be left out.
 *
 * The parent remounts this with a new `key` each time it is opened, so the list always starts
 * from the answer it is about.
 */
export function SaveFilesModal({
  content,
  defaultTitle,
  busy,
  onClose,
  onSave,
}: {
  content: string;
  defaultTitle: string;
  busy?: boolean;
  onClose: () => void;
  onSave: (title: string, files: { path: string; content: string }[]) => void;
}) {
  const [rows, setRows] = useState<SaveRow[]>(() => extractFiles(content).map((f) => ({ ...f, on: true })));
  const [title, setTitle] = useState(defaultTitle);

  const included = rows.filter((r) => r.on && r.path.trim());
  const total = included.reduce((n, r) => n + r.content.length, 0);

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title="Save into the workspace"
      footer={
        <>
          <span className="mr-auto text-[11.5px] text-faint">
            {included.length} of {rows.length} file{rows.length === 1 ? "" : "s"} · {(total / 1024).toFixed(1)} kB
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !included.length || !title.trim()}
            onClick={() => onSave(title.trim(), included.map((r) => ({ path: r.path, content: r.content })))}
          >
            <Save size={13} /> {busy ? "Saving…" : `Save ${included.length} file${included.length === 1 ? "" : "s"}`}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="label">Folder name</label>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="The name of the conversation" />
          <div className="hint">
            The files land in a project folder named after the conversation, so everything a chat produces stays together and can be opened, previewed and published later.
          </div>
        </div>

        {!rows.length ? (
          <div className="rounded-xl bg-panel2 p-6 text-center text-[12.5px] text-muted">This answer does not contain any code blocks, so there is nothing to save.</div>
        ) : (
          <div className="space-y-1.5">
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2 rounded-xl bg-panel2 px-3 py-2">
                <input
                  type="checkbox"
                  checked={r.on}
                  onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))}
                  className="h-4 w-4 flex-none accent-emerald-500"
                  aria-label={`Include ${r.path}`}
                />
                <FileCode2 size={14} className="flex-none text-faint" />
                <input
                  className="input !h-7 flex-1 !px-2 font-mono !text-[12px]"
                  value={r.path}
                  onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))}
                />
                <span className="badge flex-none">{r.lang || "text"}</span>
                {r.inferred ? (
                  <span className="badge badge-violet flex-none" title="The model did not name this file – it was named after the kind of code it contains.">
                    <Sparkles size={10} /> named
                  </span>
                ) : (
                  <span className="badge badge-green flex-none" title="The model named this file itself.">
                    <FolderOpen size={10} /> named by model
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
