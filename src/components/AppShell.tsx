"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, MessageSquare, Clapperboard, Server, Boxes, Workflow, KeyRound, FolderCode, Settings as Cog, Menu, X, Terminal, Trash2, Copy, Sun, Moon, AlertCircle, AlertTriangle, CheckCircle2, Info, ChevronRight, Brain, Gauge } from "lucide-react";
import { AppDataProvider, useApp } from "./AppData";
import { Logo } from "./Logo";
import { InstallButton, PWAProvider } from "./pwa";
import { PanelToggle, ToastProvider, cx, useDragResize, useToast } from "./ui";
import { api, copyText, useLocalStorage, type LogEntry } from "@/lib/client";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/playground", label: "Playground", icon: MessageSquare },
  { href: "/studio", label: "Media Studio", icon: Clapperboard },
  { href: "/providers", label: "Providers", icon: Server },
  { href: "/models", label: "Models", icon: Boxes },
  { href: "/combos", label: "Combos & Chains", icon: Workflow },
  { href: "/skills", label: "Skills & Agents", icon: Brain },
  { href: "/health", label: "Health & Analytics", icon: Gauge },
  { href: "/keys", label: "API & Gateway", icon: KeyRound },
  { href: "/workspace", label: "Workspace", icon: FolderCode },
  { href: "/settings", label: "Settings", icon: Cog },
];

function Sidebar({ collapsed, onToggle, mobile, onNavigate }: { collapsed: boolean; onToggle: () => void; mobile?: boolean; onNavigate?: () => void }) {
  const path = usePathname();
  const { settings, saveSettings } = useApp();
  const isCollapsed = collapsed && !mobile;
  const light = settings?.theme === "light";
  return (
    <aside className={cx("relative flex h-full flex-none flex-col bg-bg2 transition-[width] duration-200", isCollapsed ? "w-[68px]" : "w-[248px]")}>
      <div className={cx("flex items-center gap-3 px-4 pb-3 pt-4", isCollapsed && "justify-center px-0")}>
        <Logo size={34} />
        {!isCollapsed && (
          <div className="min-w-0 leading-tight">
            <div className="text-[16px] font-bold tracking-tight">Aethryn</div>
            <div className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">AI Router</div>
          </div>
        )}
      </div>
      <nav className="no-scrollbar mt-1 flex-1 space-y-0.5 overflow-y-auto px-2.5">
        {NAV.map((n) => {
          const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
          return (
            <Link key={n.href} href={n.href} onClick={onNavigate} title={n.label} className={cx("group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium transition", active ? "bg-accent/12 text-accent2" : "text-muted hover:bg-panel2 hover:text-fg", isCollapsed && "justify-center px-0")}>
              {active && <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-accent" />}
              <n.icon size={18} strokeWidth={active ? 2.3 : 1.9} />
              {!isCollapsed && <span className="truncate">{n.label}</span>}
            </Link>
          );
        })}
      </nav>
      <div className={cx("space-y-2 p-3", isCollapsed && "px-2")}>
        {!isCollapsed && <InstallButton className="w-full" />}
        <div className={cx("flex items-center gap-2", isCollapsed ? "flex-col" : "justify-between")}>
          <button className="btn btn-ghost btn-icon btn-sm" title="Toggle theme" onClick={() => saveSettings({ theme: light ? "dark" : "light" })}>
            {light ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          {!isCollapsed && (
            <div className="min-w-0 text-right text-[10.5px] leading-tight text-faint">
              Crafted by<br />
              <span className="font-semibold text-muted">Samir Uddin Ahmed</span>
            </div>
          )}
        </div>
      </div>
      {!mobile && <PanelToggle side="left" open={!collapsed} onClick={onToggle} label="sidebar" className="absolute -right-[13px] top-[72px] z-30" />}
    </aside>
  );
}

const LVL = {
  error: { icon: AlertCircle, cls: "text-danger", badge: "badge-red" },
  warn: { icon: AlertTriangle, cls: "text-warn", badge: "badge-amber" },
  info: { icon: Info, cls: "text-info", badge: "badge-blue" },
  success: { icon: CheckCircle2, cls: "text-accent2", badge: "badge-green" },
} as const;

function LogPanel() {
  const [open, setOpen] = useLocalStorage("aeth.log.open", false);
  const [height, setHeight] = useLocalStorage("aeth.log.h", 280);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<"all" | LogEntry["level"]>("all");
  const [expanded, setExpanded] = useState<Set<string | number>>(new Set());
  const [flash, setFlash] = useState(false);
  const lastId = useRef(0);
  const localN = useRef(0);
  const firstLoad = useRef(true);
  const listRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  const add = useCallback((list: LogEntry[], autoOpen: boolean) => {
    if (!list.length) return;
    setEntries((e) => [...e, ...list].slice(-1500));
    if (autoOpen && list.some((l) => l.level === "error")) {
      setOpen(true);
      setFlash(true);
      setTimeout(() => setFlash(false), 1800);
    }
  }, [setOpen]);

  useEffect(() => {
    const onLog = (e: Event) => {
      const d = (e as CustomEvent).detail as Omit<LogEntry, "id" | "ts">;
      add([{ ...d, id: `l${++localN.current}`, ts: new Date().toISOString(), local: true }], true);
    };
    window.addEventListener("aeth:log", onLog);
    const onErr = (e: ErrorEvent) => add([{ id: `l${++localN.current}`, ts: new Date().toISOString(), level: "error", source: "ui", message: e.message, detail: { file: e.filename, line: e.lineno }, local: true }], true);
    const onRej = (e: PromiseRejectionEvent) => add([{ id: `l${++localN.current}`, ts: new Date().toISOString(), level: "error", source: "ui", message: `Unhandled: ${(e.reason as Error)?.message ?? e.reason}`, local: true }], true);
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("aeth:log", onLog);
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, [add]);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (document.hidden) return;
      try {
        const rows = await api<(Omit<LogEntry, "ts"> & { ts: string; id: number })[]>(`/api/logs?since=${lastId.current}`, { quiet: true });
        if (stop || !rows.length) {
          firstLoad.current = false;
          return;
        }
        lastId.current = rows[rows.length - 1].id;
        add(rows, !firstLoad.current);
        firstLoad.current = false;
      } catch { /* server offline – ignore */ }
    };
    tick();
    const id = setInterval(tick, 2500);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [add]);

  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries.length, open, filter]);

  const shown = entries.filter((e) => filter === "all" || e.level === filter);
  const errs = entries.filter((e) => e.level === "error").length;
  const warns = entries.filter((e) => e.level === "warn").length;
  const startDrag = useDragResize({ axis: "y", min: 120, max: 640, value: height, onChange: setHeight, invert: true });
  const text = () => shown.map((e) => `[${new Date(e.ts).toLocaleTimeString()}] ${e.level.toUpperCase()} (${e.source}) ${e.message}${e.detail ? "\n    " + JSON.stringify(e.detail) : ""}`).join("\n");

  return (
    <div className="relative z-40 flex-none bg-bg2 shadow-[0_-1px_0_var(--line)]">
      {open && <div onPointerDown={startDrag} className="absolute -top-1 left-0 right-0 z-10 h-2 cursor-row-resize hover:bg-accent/40" />}
      <div className={cx("flex h-10 items-center gap-2 px-3 transition", flash && "bg-danger/15")}>
        <button className="flex items-center gap-2 text-[12.5px] font-semibold text-muted hover:text-fg" onClick={() => setOpen(!open)}>
          <Terminal size={15} className={errs ? "text-danger" : "text-accent2"} />
          Logs
        </button>
        {errs > 0 && <span className="badge badge-red">{errs} error{errs > 1 ? "s" : ""}</span>}
        {warns > 0 && <span className="badge badge-amber">{warns} warn</span>}
        <span className="hidden truncate text-[11.5px] text-faint sm:block">{entries.length ? entries[entries.length - 1].message.slice(0, 140) : "No activity yet"}</span>
        <div className="ml-auto flex items-center gap-1">
          {open && (
            <>
              <div className="no-scrollbar mr-1 hidden gap-0.5 overflow-x-auto rounded-lg bg-panel p-0.5 sm:flex">
                {(["all", "error", "warn", "info", "success"] as const).map((l) => (
                  <button key={l} onClick={() => setFilter(l)} className={cx("rounded-md px-2 py-1 text-[11px] font-semibold capitalize", filter === l ? "bg-accent/15 text-accent2" : "text-muted hover:text-fg")}>{l}</button>
                ))}
              </div>
              <button className="btn btn-sm" onClick={async () => { await copyText(text()); toast("Log copied"); }}><Copy size={13} /><span className="hidden sm:inline">Copy</span></button>
              <button className="btn btn-sm btn-danger" onClick={async () => { setEntries([]); await api("/api/logs", { method: "DELETE", quiet: true }).catch(() => {}); toast("Logs cleared"); }}><Trash2 size={13} /><span className="hidden sm:inline">Clear</span></button>
            </>
          )}
          <PanelToggle side="bottom" open={open} onClick={() => setOpen(!open)} label="log panel" />
        </div>
      </div>
      {open && (
        <div ref={listRef} style={{ height }} className="overflow-y-auto border-t border-line px-2 py-1.5 font-mono text-[12px]">
          {!shown.length && <div className="p-6 text-center text-faint">No log entries{filter !== "all" ? ` for “${filter}”` : ""}.</div>}
          {shown.map((e) => {
            const L = LVL[e.level] ?? LVL.info;
            const ex = expanded.has(e.id);
            return (
              <div key={e.id} className="row-hover rounded-lg px-2 py-1.5">
                <div className="flex cursor-pointer items-start gap-2" onClick={() => e.detail && setExpanded((s) => { const n = new Set(s); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n; })}>
                  <L.icon size={14} className={cx("mt-0.5 flex-none", L.cls)} />
                  <span className="flex-none text-faint">{new Date(e.ts).toLocaleTimeString()}</span>
                  <span className={cx("badge flex-none", L.badge)}>{e.source}</span>
                  <span className={cx("min-w-0 flex-1 whitespace-pre-wrap break-words", e.level === "error" && "text-red-300")}>{e.message}</span>
                  {e.detail && <ChevronRight size={14} className={cx("mt-0.5 flex-none text-faint transition", ex && "rotate-90")} />}
                </div>
                {ex && e.detail && <pre className="mt-1.5 ml-6 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-panel p-2.5 text-[11.5px] text-muted">{JSON.stringify(e.detail, null, 2)}</pre>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useLocalStorage("aeth.side.collapsed", false);
  const [drawer, setDrawer] = useState(false);
  const path = usePathname();
  // Close the mobile drawer on navigation.
  useEffect(() => {
    const t = setTimeout(() => setDrawer(false), 0);
    return () => clearTimeout(t);
  }, [path]);
  const current = NAV.find((n) => (n.href === "/" ? path === "/" : path.startsWith(n.href)));
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1">
        <div className="hidden md:block"><Sidebar collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} /></div>
        {drawer && (
          <div className="fixed inset-0 z-[70] md:hidden" onClick={() => setDrawer(false)}>
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
            <div className="anim-up absolute inset-y-0 left-0 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <Sidebar collapsed={false} mobile onToggle={() => {}} onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 flex-none items-center gap-3 bg-bg2 px-3 md:hidden">
            <button className="btn btn-ghost btn-icon" onClick={() => setDrawer(!drawer)} aria-label="Menu">{drawer ? <X size={18} /> : <Menu size={18} />}</button>
            <Logo size={24} />
            <span className="text-[14px] font-semibold">{current?.label ?? "Aethryn"}</span>
          </div>
          <div className="min-h-0 flex-1">{children}</div>
        </main>
      </div>
      <LogPanel />
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <PWAProvider>
        <AppDataProvider>
          <Shell>{children}</Shell>
        </AppDataProvider>
      </PWAProvider>
    </ToastProvider>
  );
}
