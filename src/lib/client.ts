"use client";
import { useEffect, useRef, useState } from "react";

export type LogEntry = { id: number | string; ts: string; level: "info" | "warn" | "error" | "success"; source: string; message: string; detail?: Record<string, unknown> | null; local?: boolean };

export function clientLog(level: LogEntry["level"], source: string, message: string, detail?: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("aeth:log", { detail: { level, source, message, detail } }));
}

export async function api<T = any>(path: string, init?: RequestInit & { json?: unknown; quiet?: boolean }): Promise<T> {
  const opts: RequestInit = { ...init };
  if (init?.json !== undefined) {
    opts.method = opts.method ?? "POST";
    opts.headers = { "content-type": "application/json", ...(init.headers ?? {}) };
    opts.body = JSON.stringify(init.json);
  }
  let res: Response;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    const msg = `Network error calling ${path}: ${(e as Error).message}. Is the Aethryn server running?`;
    if (!init?.quiet) clientLog("error", "network", msg);
    throw new Error(msg);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data && (data.error?.message ?? data.error)) || `HTTP ${res.status}`;
    // server-side handler already logged it; surface locally as well so the log panel opens instantly
    if (!init?.quiet) clientLog("error", "api", `${init?.method ?? "GET"} ${path}: ${msg}`);
    throw new Error(String(msg));
  }
  return data as T;
}

/** Reads a JSON value from localStorage, falling back when it is missing or corrupt. */
function readLS<T>(k: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(k);
    return raw != null ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function useLocalStorage<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  // Read the stored value lazily so the first render already has the persisted value and no
  // cascading render is needed.
  const [val, setVal] = useState<T>(() => readLS(key, initial));
  const keyRef = useRef(key);
  // When the key changes, re-read the new entry. Deferred so the update happens outside the
  // effect body (React Compiler's `set-state-in-effect` rule).
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    const t = setTimeout(() => setVal(readLS(key, initial)), 0);
    return () => clearTimeout(t);
  }, [key, initial]);
  const set = (v: T | ((p: T) => T)) => {
    setVal((prev) => {
      const next = typeof v === "function" ? (v as (p: T) => T)(prev) : v;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch { /* */ }
      return next;
    });
  };
  return [val, set];
}

export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const fmtNum = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
export const ago = (d: string | Date) => {
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

export function downloadBlob(name: string, data: Blob | string, type = "text/plain") {
  const blob = typeof data === "string" ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
