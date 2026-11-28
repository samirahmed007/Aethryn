"use client";
import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, Clock, Coins, Gauge, RefreshCw, RotateCcw, Server, TrendingUp, Zap, XCircle } from "lucide-react";
import { Empty, PageHeader, Tabs, cx, useToast } from "./ui";
import { api, fmtNum } from "@/lib/client";
import { formatCost } from "@/lib/pricing";

type HealthRow = {
  providerId: string;
  name: string;
  category: string;
  enabled: boolean;
  ready: boolean;
  status: "healthy" | "degraded" | "tripped" | "unknown";
  label: string;
  successRate: number;
  avgLatencyMs: number;
  lastLatencyMs: number;
  openUntil: number;
  lastError: string;
  score: number;
  models: number;
  freeModels: number;
  cheapest: number;
};

type Analytics = {
  days: number;
  totals: { requests: number; errors: number; successRate: number; tokens: number; cost: number; avgLatency: number; freeTokenShare: number };
  byModel: { model: string; provider: string; requests: number; ok: number; tokens: number; cost: number; latency: number }[];
  byProvider: { provider: string; requests: number; ok: number; tokens: number; cost: number }[];
  byDay: { day: string; requests: number; tokens: number; cost: number; errors: number }[];
  health: { healthy: number; degraded: number; tripped: number; avgLatencyMs: number };
};

const STATUS: Record<string, { cls: string; dot: string; icon: typeof CheckCircle2 }> = {
  healthy: { cls: "badge-green", dot: "bg-accent", icon: CheckCircle2 },
  degraded: { cls: "badge-amber", dot: "bg-warn", icon: AlertTriangle },
  tripped: { cls: "badge-red", dot: "bg-danger", icon: XCircle },
  unknown: { cls: "badge", dot: "bg-faint", icon: Activity },
};

export function HealthDashboard() {
  const toast = useToast();
  const [tab, setTab] = useState<"health" | "cost">("health");
  const [rows, setRows] = useState<HealthRow[]>([]);
  const [summary, setSummary] = useState<HealthRow[] extends never ? never : { healthy: number; degraded: number; tripped: number; avgLatencyMs: number }>({ healthy: 0, degraded: 0, tripped: 0, avgLatencyMs: 0 });
  const [an, setAn] = useState<Analytics | null>(null);
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [h, a] = await Promise.all([
        api<{ rows: HealthRow[]; summary: typeof summary }>("/api/health/providers"),
        api<Analytics>(`/api/analytics?days=${days}`),
      ]);
      setRows(h.rows);
      setSummary(h.summary);
      setAn(a);
    } catch {
      /* server may be starting */
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    const t = setTimeout(() => load(), 0);
    const id = setInterval(load, 10_000);
    return () => {
      clearTimeout(t);
      clearInterval(id);
    };
  }, [load]);

  const reset = async () => {
    await api("/api/health/providers", { method: "DELETE" }).catch(() => {});
    toast("Provider health reset");
    load();
  };

  const maxDay = Math.max(1, ...(an?.byDay ?? []).map((d) => d.requests));

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-7">
        <PageHeader
          icon={<Gauge size={20} />}
          title="Health & Analytics"
          subtitle="Live provider health, the automatic circuit breaker, and exactly what each model costs you."
          actions={
            <>
              <button className="btn" onClick={reset} title="Reset all provider health">
                <RotateCcw size={14} /> Reset health
              </button>
              <button className="btn" onClick={load}>
                <RefreshCw size={14} /> Refresh
              </button>
            </>
          }
        />

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { l: "Healthy providers", v: `${summary.healthy}`, i: CheckCircle2, c: "text-accent2" },
            { l: "Degraded", v: `${summary.degraded}`, i: AlertTriangle, c: "text-warn" },
            { l: "Tripped (auto-skipped)", v: `${summary.tripped}`, i: XCircle, c: "text-danger" },
            { l: "Average latency", v: summary.avgLatencyMs ? `${summary.avgLatencyMs} ms` : "–", i: Clock, c: "text-info" },
          ].map((x) => (
            <div key={x.l} className="card p-4">
              <x.i size={16} className={`mb-2 ${x.c}`} />
              <div className="text-2xl font-bold">{x.v}</div>
              <div className="text-[11.5px] text-muted">{x.l}</div>
            </div>
          ))}
        </div>

        <Tabs value={tab} onChange={setTab} tabs={[{ id: "health", label: "Provider health" }, { id: "cost", label: "Cost & usage" }]} />

        {tab === "health" && (
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] text-[12.5px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
                    <th className="px-4 py-2.5 font-semibold">Provider</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold">Success</th>
                    <th className="px-4 py-2.5 font-semibold">Avg latency</th>
                    <th className="px-4 py-2.5 font-semibold">Health score</th>
                    <th className="px-4 py-2.5 font-semibold">Models</th>
                    <th className="px-4 py-2.5 font-semibold">Free</th>
                    <th className="px-4 py-2.5 font-semibold">From</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && !rows.length && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-muted">
                        <div className="skeleton mx-auto h-10 w-full max-w-md" />
                      </td>
                    </tr>
                  )}
                  {rows.map((r) => {
                    const s = STATUS[r.status] ?? STATUS.unknown;
                    return (
                      <tr key={r.providerId} className={cx("border-b border-line last:border-0", !r.enabled && "opacity-50")}>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className={cx("dot", s.dot)} />
                            <span className="font-medium">{r.name}</span>
                            {!r.enabled && <span className="badge">off</span>}
                            {r.enabled && !r.ready && <span className="badge badge-amber">no key</span>}
                          </div>
                          {r.lastError && <div className="mt-0.5 max-w-[320px] truncate text-[11px] text-danger" title={r.lastError}>{r.lastError}</div>}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={cx("badge", s.cls)}>{r.label}</span>
                        </td>
                        <td className="px-4 py-2.5">{r.status === "unknown" ? <span className="text-faint">–</span> : `${r.successRate}%`}</td>
                        <td className="px-4 py-2.5 text-muted">{r.avgLatencyMs ? `${r.avgLatencyMs} ms` : "–"}</td>
                        <td className="px-4 py-2.5">
                          {r.status === "unknown" ? (
                            <span className="font-mono text-[11px] text-faint">untested</span>
                          ) : (
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-panel3">
                                <div className={cx("h-full rounded-full", r.score > 0.7 ? "bg-accent" : r.score > 0.4 ? "bg-warn" : "bg-danger")} style={{ width: `${Math.round(r.score * 100)}%` }} />
                              </div>
                              <span className="font-mono text-[11px] text-muted">{r.score.toFixed(2)}</span>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-muted">{r.models}</td>
                        <td className="px-4 py-2.5 text-muted">{r.freeModels}</td>
                        <td className="px-4 py-2.5 text-muted">{r.cheapest ? `${formatCost(r.cheapest)}/M` : "free"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!loading && !rows.length && <Empty icon={<Server size={20} />} title="No provider data yet" hint="Health is recorded as requests flow through the router." />}
          </div>
        )}

        {tab === "cost" && an && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12.5px] text-muted">Window:</span>
              {[1, 7, 30, 90].map((d) => (
                <button key={d} className={cx("btn btn-sm", days === d && "btn-primary")} onClick={() => setDays(d)}>
                  {d}d
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[
                { l: "Requests", v: fmtNum(an.totals.requests), i: TrendingUp },
                { l: "Success rate", v: `${an.totals.successRate}%`, i: CheckCircle2 },
                { l: "Tokens", v: fmtNum(an.totals.tokens), i: Zap },
                { l: "Estimated cost", v: formatCost(an.totals.cost), i: Coins },
                { l: "Free token share", v: `${an.totals.freeTokenShare}%`, i: Gauge },
              ].map((x) => (
                <div key={x.l} className="card p-4">
                  <x.i size={16} className="mb-2 text-accent2" />
                  <div className="text-xl font-bold">{x.v}</div>
                  <div className="text-[11.5px] text-muted">{x.l}</div>
                </div>
              ))}
            </div>

            {an.byDay.length > 0 && (
              <div className="card p-5">
                <h3 className="mb-4 text-[14px] font-semibold">Requests per day</h3>
                <div className="flex h-32 items-end gap-1.5">
                  {an.byDay.map((d) => (
                    <div key={d.day} className="group relative flex flex-1 flex-col justify-end" title={`${d.day}: ${d.requests} requests · ${fmtNum(d.tokens)} tokens · ${formatCost(d.cost)}`}>
                      <div className="w-full rounded-t bg-danger/70" style={{ height: `${(d.errors / maxDay) * 100}%` }} />
                      <div className="w-full rounded-t bg-gradient-to-t from-emerald-600 to-emerald-400" style={{ height: `${Math.max((d.requests / maxDay) * 100, d.requests ? 3 : 0)}%` }} />
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex justify-between text-[10.5px] text-faint">
                  <span>{an.byDay[0]?.day}</span>
                  <span>{an.byDay[an.byDay.length - 1]?.day}</span>
                </div>
              </div>
            )}

            <div className="card overflow-hidden">
              <h3 className="border-b border-line px-4 py-3 text-[14px] font-semibold">Cost by model</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-[12.5px]">
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-faint">
                      <th className="px-4 py-2.5 font-semibold">Model</th>
                      <th className="px-4 py-2.5 font-semibold">Provider</th>
                      <th className="px-4 py-2.5 font-semibold">Requests</th>
                      <th className="px-4 py-2.5 font-semibold">Tokens</th>
                      <th className="px-4 py-2.5 font-semibold">Avg latency</th>
                      <th className="px-4 py-2.5 font-semibold">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {an.byModel.map((m) => (
                      <tr key={m.model} className="border-b border-line last:border-0">
                        <td className="px-4 py-2.5 font-mono text-[12px]">{m.model}</td>
                        <td className="px-4 py-2.5 text-muted">{m.provider || "–"}</td>
                        <td className="px-4 py-2.5">{m.requests}</td>
                        <td className="px-4 py-2.5 text-muted">{fmtNum(m.tokens)}</td>
                        <td className="px-4 py-2.5 text-muted">{m.requests ? `${Math.round(m.latency / m.requests)} ms` : "–"}</td>
                        <td className="px-4 py-2.5 font-medium">{formatCost(m.cost)}</td>
                      </tr>
                    ))}
                    {!an.byModel.length && (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-muted">No traffic recorded in this window yet.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
