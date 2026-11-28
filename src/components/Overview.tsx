"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Activity, ArrowRight, CheckCircle2, Circle, Clapperboard, Clock, Cpu, Download, FolderCode, KeyRound, MessageSquare, Server, Workflow, Zap, Boxes, Sparkles, Monitor } from "lucide-react";
import { useApp } from "./AppData";
import { Logo } from "./Logo";
import { CopyBtn, cx } from "./ui";
import { InstallButton, useInstall } from "./pwa";
import { api, ago, fmtNum } from "@/lib/client";
import { providerState } from "./ProvidersView";

type Stats = { total: number; ok: number; successRate: number; avgLatency: number; tokens: number; hours: { h: number; ok: number; err: number }[]; top: { model: string; n: number }[]; recent: { id: number; ts: string; endpoint: string; requestedModel: string; provider: string; model: string; ok: boolean; latencyMs: number; error: string; status: number }[]; keys: number; media: number; chats: number };

export function Overview() {
  const { providers, models, combos, settings, loaded } = useApp();
  const { installed } = useInstall();
  const [s, setS] = useState<Stats | null>(null);
  const [origin, setOrigin] = useState(() => (typeof window !== "undefined" ? window.location.origin : ""));
  useEffect(() => {
    const f = () => api<Stats>("/api/stats", { quiet: true }).then(setS).catch(() => {});
    f();
    const id = setInterval(f, 8000);
    return () => clearInterval(id);
  }, []);

  const enabledP = providers.filter((p) => p.enabled);
  const readyP = enabledP.filter((p) => !p.requiresKey || p.apiKey);
  const enabledM = models.filter((m) => m.enabled && providers.find((p) => p.id === m.providerId)?.enabled);
  const byType = (t: string) => enabledM.filter((m) => m.type === t).length;
  const max = Math.max(1, ...(s?.hours ?? []).map((h) => h.ok + h.err));

  const steps = [
    { done: readyP.length > 0, label: "Enable a provider", hint: "Free no-key providers work instantly", href: "/providers" },
    { done: enabledM.length > 0, label: "Fetch & enable models", hint: "Auto-fetch the live list and test capabilities", href: "/providers" },
    { done: combos.length > 0, label: "Create a combo model", hint: "Name it anything – e.g. claude-opus-5-5", href: "/combos" },
    { done: (s?.keys ?? 0) > 0, label: "Generate an API key", hint: "Use it in Claude Code, Cline, VS Code…", href: "/keys" },
    { done: installed, label: "Install the app (PWA)", hint: "Mobile & desktop, works like a native app", href: "/settings" },
  ];
  const doneN = steps.filter((x) => x.done).length;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
        <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0b2a22] via-panel to-[#101a33] p-6 ring-1 ring-line2 md:p-9">
          <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-accent/20 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-24 left-1/3 h-64 w-64 rounded-full bg-violet-500/15 blur-3xl" />
          <div className="relative flex flex-wrap items-center justify-between gap-6">
            <div className="max-w-xl">
              <div className="mb-3 flex items-center gap-3"><Logo size={44} /><span className="badge badge-green">Multi-provider AI router</span></div>
              <h1 className="text-3xl font-bold tracking-tight md:text-4xl">Welcome to <span className="gradient-text">Aethryn</span></h1>
              <p className="mt-2 text-[14px] text-muted">One gateway for every model. Route chat, image and video across free and paid providers with automatic fallback, build custom combo models, and chat with an autonomous agent that has its own workspace.</p>
              <div className="mt-5 flex flex-wrap gap-2.5">
                <Link href="/playground" className="btn btn-primary !h-10 !px-4"><MessageSquare size={15} /> Open Playground</Link>
                <Link href="/studio" className="btn !h-10 !px-4"><Clapperboard size={15} /> Media Studio</Link>
                {!installed && <InstallButton className="!h-10 !px-4" />}
              </div>
            </div>
            <div className="grid w-full grid-cols-2 gap-3 sm:w-auto sm:grid-cols-2">
              {[
                { l: "Providers ready", v: `${readyP.length}/${providers.length}`, i: Server },
                { l: "Routable models", v: fmtNum(enabledM.length), i: Boxes },
                { l: "Combo models", v: combos.filter((c) => c.enabled).length, i: Workflow },
                { l: "Chats", v: s?.chats ?? "–", i: MessageSquare },
              ].map((x) => (
                <div key={x.l} className="min-w-[132px] rounded-2xl bg-black/25 p-4 backdrop-blur">
                  <x.i size={16} className="mb-2 text-accent2" />
                  <div className="text-2xl font-bold">{x.v}</div>
                  <div className="text-[11.5px] text-muted">{x.l}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <div className="grid gap-5 lg:grid-cols-3">
          <section className="card p-5 lg:col-span-1">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-[14px] font-semibold">Getting started</h3><span className="badge badge-green">{doneN}/{steps.length}</span></div>
            <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-panel3"><div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all" style={{ width: `${(doneN / steps.length) * 100}%` }} /></div>
            <div className="space-y-1">
              {steps.map((st) => (
                <Link key={st.label} href={st.href} className="row-hover flex items-center gap-3 rounded-xl px-2.5 py-2.5">
                  {st.done ? <CheckCircle2 size={18} className="flex-none text-accent2" /> : <Circle size={18} className="flex-none text-faint" />}
                  <div className="min-w-0 flex-1"><div className={cx("text-[13px] font-medium", st.done && "text-muted line-through")}>{st.label}</div><div className="text-[11.5px] text-faint">{st.hint}</div></div>
                  <ArrowRight size={14} className="text-faint" />
                </Link>
              ))}
            </div>
          </section>

          <section className="card p-5 lg:col-span-2">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Activity size={16} className="text-accent2" /> Traffic · last 24h</h3>
              <div className="flex gap-4 text-[12px] text-muted"><span><b className="text-fg">{s?.total ?? 0}</b> requests</span><span><b className="text-fg">{s?.successRate ?? 100}%</b> success</span><span><b className="text-fg">{s?.avgLatency ?? 0}</b> ms avg</span><span><b className="text-fg">{fmtNum(s?.tokens ?? 0)}</b> tokens</span></div>
            </div>
            <div className="mt-4 flex h-36 items-end gap-1">
              {(s?.hours ?? Array.from({ length: 24 }, (_, i) => ({ h: i, ok: 0, err: 0 }))).map((h, i) => (
                <div key={i} className="group relative flex flex-1 flex-col justify-end" title={`${h.h}:00 – ${h.ok} ok, ${h.err} errors`}>
                  <div className="w-full rounded-t bg-danger/80" style={{ height: `${(h.err / max) * 100}%` }} />
                  <div className={cx("w-full bg-gradient-to-t from-emerald-600 to-emerald-400", h.err === 0 && "rounded-t")} style={{ height: `${Math.max((h.ok / max) * 100, h.ok + h.err === 0 ? 2 : 0)}%`, opacity: h.ok + h.err === 0 ? 0.2 : 1 }} />
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[10.5px] text-faint"><span>24h ago</span><span>now</span></div>
          </section>
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <section className="card space-y-3 p-5">
            <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Cpu size={16} className="text-accent2" /> Gateway</h3>
            {[["OpenAI base URL", `${origin}/v1`], ["Anthropic base URL (Claude Code)", origin]].map(([l, v]) => (
              <div key={l} className="rounded-xl bg-panel2 p-3"><div className="mb-1 text-[11px] font-semibold text-muted">{l}</div><div className="flex items-center gap-2"><code className="min-w-0 flex-1 break-all font-mono text-[12.5px] text-accent2">{v}</code><CopyBtn text={v} /></div></div>
            ))}
            <div className="grid grid-cols-3 gap-2 text-center">
              {[["Chat", byType("chat")], ["Image", byType("image")], ["Video", byType("video")]].map(([l, n]) => <div key={l as string} className="rounded-xl bg-panel2 py-2.5"><div className="text-lg font-bold">{n}</div><div className="text-[11px] text-muted">{l} models</div></div>)}
            </div>
            <Link href="/keys" className="btn w-full"><KeyRound size={14} /> Manage keys &amp; setup guides</Link>
          </section>

          <section className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 text-[14px] font-semibold"><Server size={16} className="text-accent2" /> Provider health</h3>
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {!loaded && <div className="skeleton h-40" />}
              {providers.filter((p) => p.enabled || (p.apiKey && p.requiresKey)).slice(0, 14).map((p) => {
                const st = providerState(p, models.filter((m) => m.providerId === p.id && m.enabled).length);
                return <div key={p.id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5"><span className={cx("dot", st.dot)} /><span className="flex-1 truncate text-[13px]">{p.name}</span><span className={cx("badge", st.cls)}>{st.label}</span></div>;
              })}
              {providers.every((p) => !p.enabled) && <div className="p-4 text-center text-[12.5px] text-muted">No providers enabled yet.</div>}
            </div>
            <Link href="/providers" className="btn mt-3 w-full">Configure providers</Link>
          </section>

          <section className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 text-[14px] font-semibold"><Sparkles size={16} className="text-accent2" /> Top models · 24h</h3>
            <div className="space-y-2.5">
              {(s?.top ?? []).map((t) => (
                <div key={t.model}><div className="mb-1 flex justify-between text-[12.5px]"><span className="truncate">{t.model}</span><span className="text-muted">{t.n}</span></div><div className="h-1.5 overflow-hidden rounded-full bg-panel3"><div className="h-full rounded-full bg-accent" style={{ width: `${(t.n / (s?.top[0]?.n || 1)) * 100}%` }} /></div></div>
              ))}
              {!s?.top.length && <div className="py-8 text-center text-[12.5px] text-muted">No traffic yet – try the Playground.</div>}
            </div>
            <div className="mt-4 rounded-xl bg-panel2 p-3 text-[12px] text-muted"><b className="text-fg">Default model:</b> {settings?.defaultModel ?? "auto"}</div>
          </section>
        </div>

        <section className="card p-5">
          <h3 className="mb-3 flex items-center gap-2 text-[14px] font-semibold"><Clock size={16} className="text-accent2" /> Recent requests</h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-[12.5px]">
              <thead><tr className="text-left text-[11px] uppercase tracking-wider text-faint"><th className="pb-2 font-semibold">Time</th><th className="pb-2 font-semibold">Endpoint</th><th className="pb-2 font-semibold">Requested</th><th className="pb-2 font-semibold">Served by</th><th className="pb-2 font-semibold">Latency</th><th className="pb-2 font-semibold">Status</th></tr></thead>
              <tbody>
                {(s?.recent ?? []).map((r) => (
                  <tr key={r.id} className="border-t border-line"><td className="py-2 text-muted">{ago(r.ts)}</td><td className="py-2 font-mono text-[11.5px]">{r.endpoint}</td><td className="py-2">{r.requestedModel || "–"}</td><td className="py-2">{r.provider ? `${r.provider} · ${r.model}` : "–"}</td><td className="py-2 text-muted">{r.latencyMs}ms</td><td className="py-2">{r.ok ? <span className="badge badge-green">OK</span> : <span className="badge badge-red" title={r.error}>Failed</span>}</td></tr>
                ))}
              </tbody>
            </table>
            {!s?.recent.length && <div className="py-8 text-center text-[12.5px] text-muted">Requests through the Playground, Studio and gateway appear here.</div>}
          </div>
        </section>

        <div className="grid gap-5 md:grid-cols-3">
          {[
            { i: FolderCode, t: "Agent workspace", d: "Autonomous agent builds, installs, runs & tests real projects.", href: "/workspace" },
            { i: Zap, t: "Combos & fallback", d: "Chain models across providers in your own order.", href: "/combos" },
            { i: Monitor, t: "Desktop & tray", d: "Run as a tray app with the launcher in Settings.", href: "/settings" },
          ].map((x) => (
            <Link key={x.t} href={x.href} className="card group flex items-start gap-3 p-5 transition hover:ring-accent/40"><div className="grid h-10 w-10 flex-none place-items-center rounded-xl bg-accent/15 text-accent2"><x.i size={18} /></div><div><div className="text-[14px] font-semibold">{x.t}</div><div className="text-[12.5px] text-muted">{x.d}</div></div></Link>
          ))}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 pb-4 text-[12px] text-faint"><span>Aethryn · Multi-provider AI router</span><span className="flex items-center gap-1.5"><Download size={12} /> Crafted by <b className="text-muted">Samir Uddin Ahmed</b></span></footer>
      </div>
    </div>
  );
}
