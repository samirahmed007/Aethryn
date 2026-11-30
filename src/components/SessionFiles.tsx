"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Download, FileCode2, FileImage, FileText, GitCompare, RefreshCw, ShieldQuestion, X, XCircle } from "lucide-react";
import { Modal, Spinner, cx } from "./ui";
import { api, fmtBytes } from "@/lib/client";

export type SessionFile = { path: string; name: string; size: number; mtime: number; kind: "code" | "doc" | "image" | "other" };

export type SessionPatch = {
  id: string;
  path: string;
  kind: "create" | "update" | "delete";
  title: string;
  reason: string;
  diff: string;
  added: number;
  removed: number;
  createdAt: number;
  status: "pending" | "applied" | "rejected";
};

const ICON: Record<SessionFile["kind"], typeof FileText> = {
  code: FileCode2,
  doc: FileText,
  image: FileImage,
  other: FileText,
};

/**
 * A unified-diff viewer.
 *
 * The diff is rendered line by line so added lines read green and removed lines red, which is
 * the fastest way for a user to decide whether to approve a change.
 */
export function DiffView({ diff, className }: { diff: string; className?: string }) {
  const lines = useMemo(() => diff.split("\n"), [diff]);
  if (!diff.trim()) return <div className={cx("px-3 py-6 text-center text-[12.5px] text-muted", className)}>No changes.</div>;
  return (
    <div className={cx("overflow-auto rounded-xl bg-black/25 font-mono text-[11.5px] leading-[1.55]", className)}>
      <pre className="m-0 min-w-max p-2">
        {lines.map((l, i) => {
          const kind = l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : l.startsWith("---") || l.startsWith("+++") ? "meta" : "ctx";
          const color =
            kind === "add" ? "text-emerald-300 bg-emerald-500/10" : kind === "del" ? "text-rose-300 bg-rose-500/10" : kind === "hunk" ? "text-sky-300" : kind === "meta" ? "text-faint" : "text-muted";
          return (
            <div key={i} className={cx("whitespace-pre px-2", color)}>
              {l === "" ? " " : l}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

/**
 * The approval prompt for a proposed patch.
 *
 * Nothing is written to disk until the user presses Apply – the patch lives in the session's
 * patch queue until then.
 */
export function PatchApproval({
  patch,
  onApply,
  onReject,
  onClose,
}: {
  patch: SessionPatch | null;
  onApply: (id: string) => Promise<void> | void;
  onReject: (id: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!patch) return null;
  return (
    <Modal
      open={!!patch}
      onClose={onClose}
      wide
      title={
        <span className="flex items-center gap-2">
          <GitCompare size={15} className="text-accent2" />
          {patch.title}
        </span>
      }
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-[11.5px] text-faint">
            <span className="text-emerald-400">+{patch.added}</span> <span className="text-rose-400">-{patch.removed}</span>
            {patch.reason ? ` · ${patch.reason}` : ""}
          </span>
          <div className="flex items-center gap-2">
            <button className="btn btn-ghost" disabled={busy} onClick={onClose}>
              Later
            </button>
            <button
              className="btn btn-ghost !text-rose-300"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onReject(patch.id);
                setBusy(false);
              }}
            >
              <XCircle size={14} /> Discard
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onApply(patch.id);
                setBusy(false);
              }}
            >
              {busy ? <Spinner /> : <Check size={14} />} Apply patch
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-2 rounded-xl bg-warn/10 p-3 text-[12.5px] text-warn">
          <ShieldQuestion size={15} className="mt-0.5 flex-none" />
          <span>This change has not been written yet. Review the diff and approve it to apply the patch to the file.</span>
        </div>
        <DiffView diff={patch.diff} className="max-h-[52vh]" />
      </div>
    </Modal>
  );
}

/**
 * The file list of a chat session's own workspace.
 */
export function SessionFilesPanel({
  sessionId,
  open,
  onClose,
  onError,
}: {
  sessionId: string;
  open: boolean;
  onClose: () => void;
  onError?: (m: string) => void;
}) {
  const [files, setFiles] = useState<SessionFile[]>([]);
  const [patches, setPatches] = useState<SessionPatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [viewing, setViewing] = useState<{ path: string; text: string } | null>(null);
  const [active, setActive] = useState<SessionPatch | null>(null);
  const [busyId, setBusyId] = useState("");
  const [ephemeral, setEphemeral] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    try {
      const r = await api<{ files: SessionFile[]; patches: SessionPatch[]; ephemeral?: boolean }>(`/api/sessions/${sessionId}/files`, { quiet: true });
      if (!mounted.current) return;
      setFiles(r.files ?? []);
      setPatches(r.patches ?? []);
      setEphemeral(!!r.ephemeral);
      const pending = (r.patches ?? []).find((p) => p.status === "pending");
      setActive((cur) => cur ?? pending ?? null);
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [sessionId, onError]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open || !sessionId) return;
    // Deferred so the state update happens outside the effect body.
    const t0 = setTimeout(() => void load(), 0);
    const t = setInterval(() => void load(), 8000);
    return () => {
      clearTimeout(t0);
      clearInterval(t);
    };
  }, [open, sessionId, load]);

  const pending = patches.filter((p) => p.status === "pending");

  const openFile = async (f: SessionFile) => {
    setBusyId(f.path);
    try {
      const r = await api<{ text: string }>(`/api/sessions/${sessionId}/files`, { json: { action: "read", path: f.path }, quiet: true });
      setViewing({ path: f.path, text: r.text ?? "" });
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusyId("");
    }
  };

  const download = async (f: SessionFile) => {
    try {
      const r = await api<{ text: string }>(`/api/sessions/${sessionId}/files`, { json: { action: "read", path: f.path } });
      const blob = new Blob([r.text ?? ""], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      onError?.((e as Error).message);
    }
  };

  const apply = async (id: string) => {
    const r = await api<{ ok: boolean; message: string }>(`/api/sessions/${sessionId}/files`, { json: { action: "apply", id } });
    if (r.ok) onError?.(""); // clears any error styling
    await load();
    setActive(null);
  };

  const reject = async (id: string) => {
    await api(`/api/sessions/${sessionId}/files`, { json: { action: "reject", id }, quiet: true });
    await load();
    setActive(null);
  };

  const shown = files.filter((f) => !q || f.path.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <Modal open={open} onClose={onClose} wide title={`Session workspace · ${files.length} file${files.length === 1 ? "" : "s"}`}>
        <div className="space-y-3">
          {pending.length > 0 && (
            <div className="rounded-xl bg-accent/10 p-3 text-[12.5px]">
              <div className="mb-2 flex items-center gap-2 font-medium">
                <GitCompare size={14} className="text-accent2" /> {pending.length} change{pending.length === 1 ? "" : "s"} waiting for your approval
              </div>
              <div className="flex flex-wrap gap-2">
                {pending.map((p) => (
                  <button key={p.id} className="btn btn-sm" onClick={() => setActive(p)}>
                    {p.title} <span className="text-emerald-400">+{p.added}</span> <span className="text-rose-400">-{p.removed}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <input className="input flex-1" placeholder="Filter files…" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn btn-ghost btn-icon" title="Refresh" onClick={() => void load()}>
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
          </div>

          {ephemeral && (
            <div className="rounded-xl bg-warn/10 p-3 text-[12px] leading-snug text-warn">
              This deployment stores sessions in temporary storage, so the files live only as long as the server instance. Run Aethryn yourself to keep them permanently.
            </div>
          )}

          {loading && !files.length ? (
            <div className="grid place-items-center py-10 text-muted">
              <Spinner size={18} />
            </div>
          ) : !shown.length ? (
            <div className="py-10 text-center text-[12.5px] text-muted">
              No files yet. Ask the agent to create something and the file will appear here.
            </div>
          ) : (
            <div className="max-h-[52vh] overflow-auto rounded-xl ring-1 ring-line">
              {shown.map((f) => {
                const I = ICON[f.kind];
                return (
                  <div key={f.path} className="flex items-center gap-2 border-b border-line/60 px-3 py-2 last:border-0 hover:bg-panel/60">
                    <I size={14} className="flex-none text-muted" />
                    <span className="min-w-0 flex-1 truncate text-[12.5px]" title={f.path}>
                      {f.path}
                    </span>
                    <span className="flex-none text-[11px] text-faint">{fmtBytes(f.size)}</span>
                    <button className="btn btn-ghost btn-icon btn-sm" title="Open" onClick={() => void openFile(f)} disabled={busyId === f.path}>
                      <ChevronRight size={13} />
                    </button>
                    <button className="btn btn-ghost btn-icon btn-sm" title="Download" onClick={() => void download(f)}>
                      <Download size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      <Modal open={!!viewing} onClose={() => setViewing(null)} wide title={viewing?.path ?? ""}>
        <pre className="max-h-[64vh] overflow-auto rounded-xl bg-black/25 p-3 font-mono text-[11.5px] leading-[1.55]">{viewing?.text ?? ""}</pre>
      </Modal>

      <PatchApproval patch={active} onApply={apply} onReject={reject} onClose={() => setActive(null)} />
    </>
  );
}
