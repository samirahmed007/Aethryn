"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Search, X, Info, AlertTriangle, CheckCircle2 } from "lucide-react";
import { copyText } from "@/lib/client";
import { Chevron, PanelIcon, panelChevronDir } from "./icons";

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(" ");

export function Toggle({ on, onChange, disabled, small, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; small?: boolean; label?: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label ?? "toggle"} disabled={disabled} className={cx("tgl", small && "tgl-sm")} onClick={(e) => { e.stopPropagation(); onChange(!on); }} />;
}

export function Checkbox({ checked, indeterminate, onChange }: { checked: boolean; indeterminate?: boolean; onChange: (v: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate && !checked;
  }, [indeterminate, checked]);
  return <input ref={ref} type="checkbox" className="chk" checked={checked} onChange={(e) => onChange(e.target.checked)} onClick={(e) => e.stopPropagation()} />;
}

export function SearchBox({ value, onChange, placeholder = "Search…", className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cx("relative", className)}>
      <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
      <input className="input !pl-9 !pr-8" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {value && (
        <button className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-faint hover:text-fg" onClick={() => onChange("")} aria-label="Clear">
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export function CopyBtn({ text, label, className, small = true }: { text: string; label?: string; className?: string; small?: boolean }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className={cx("btn", small && "btn-sm", !label && "btn-icon", className)}
      title="Copy"
      onClick={async (e) => {
        e.stopPropagation();
        if (await copyText(text)) {
          setOk(true);
          setTimeout(() => setOk(false), 1400);
        }
      }}
    >
      {ok ? <Check size={14} className="text-accent2" /> : <Copy size={14} />}
      {label && <span>{ok ? "Copied" : label}</span>}
    </button>
  );
}

/**
 * Premium collapse/expand handle for any toggleable panel.
 *
 * The glyph is the product's own panel icon: a rounded outline with a solid bar on the edge
 * the panel folds towards. It shows the *result* of pressing the handle, just like the
 * reference sidebar toggles in an editor, and stays unambiguous at 14 px.
 */
export function PanelToggle({ side, open, onClick, label, className }: { side: "left" | "right" | "top" | "bottom"; open: boolean; onClick: () => void; label?: string; className?: string }) {
  return (
    <button type="button" className={cx("panel-toggle", className)} onClick={onClick} title={`${open ? "Collapse" : "Expand"}${label ? " " + label : ""}`} aria-label={`${open ? "Collapse" : "Expand"} ${label ?? "panel"}`} aria-expanded={open}>
      <PanelIcon side={side} open={open} size={17} />
    </button>
  );
}

export function Modal({ open, onClose, title, children, wide, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/65 p-0 backdrop-blur-sm sm:items-center sm:p-6" onMouseDown={onClose}>
      <div className={cx("anim-pop flex max-h-[92dvh] w-full flex-col rounded-t-3xl bg-solid shadow-2xl ring-1 ring-line2 sm:rounded-3xl", wide ? "sm:max-w-3xl" : "sm:max-w-lg")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <h3 className="text-[15px] font-semibold">{title}</h3>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 px-5 pb-5 pt-1">{footer}</div>}
      </div>
    </div>
  );
}

type Toast = { id: number; msg: string; kind: "ok" | "err" | "info" };
const ToastCtx = createContext<(msg: string, kind?: Toast["kind"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((msg: string, kind: Toast["kind"] = "ok") => {
    const id = Date.now() + Math.random();
    setList((l) => [...l.slice(-3), { id, msg, kind }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), 3600);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-14 left-1/2 z-[120] flex -translate-x-1/2 flex-col items-center gap-2 px-3">
        {list.map((t) => (
          <div key={t.id} className="anim-pop pointer-events-auto flex max-w-[92vw] items-center gap-2 rounded-xl bg-solid px-3.5 py-2.5 text-[13px] shadow-2xl ring-1 ring-line2">
            {t.kind === "ok" ? <CheckCircle2 size={15} className="text-accent2" /> : t.kind === "err" ? <AlertTriangle size={15} className="text-danger" /> : <Info size={15} className="text-info" />}
            <span>{t.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function Empty({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      {icon && <div className="mb-1 grid h-12 w-12 place-items-center rounded-2xl bg-panel2 text-muted">{icon}</div>}
      <div className="text-[14px] font-semibold">{title}</div>
      {hint && <div className="max-w-sm text-[12.5px] text-muted">{hint}</div>}
      {action}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, icon }: { title: string; subtitle?: string; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-center gap-3">
        {icon && <div className="grid h-10 w-10 place-items-center rounded-xl bg-accent/15 text-accent2">{icon}</div>}
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="no-scrollbar inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-panel p-1 ring-1 ring-line">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className={cx("flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[12.5px] font-semibold transition", value === t.id ? "bg-accent/15 text-accent2" : "text-muted hover:text-fg")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="spin inline-block rounded-full border-2 border-current border-t-transparent" style={{ width: size, height: size }} />;
}

/** Drag-resize handle helper hook */
export function useDragResize(opts: { axis: "x" | "y"; min: number; max: number; value: number; onChange: (v: number) => void; invert?: boolean }) {
  const { axis, min, max, value, onChange, invert } = opts;
  return (e: React.PointerEvent) => {
    e.preventDefault();
    const start = axis === "x" ? e.clientX : e.clientY;
    const init = value;
    const move = (ev: PointerEvent) => {
      const d = (axis === "x" ? ev.clientX : ev.clientY) - start;
      onChange(Math.max(min, Math.min(max, init + (invert ? -d : d))));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
}
