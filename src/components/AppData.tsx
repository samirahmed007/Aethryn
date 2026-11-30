"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import { api } from "@/lib/client";
import type { P, M, C, AppSettings } from "@/lib/types";

type Ctx = {
  providers: P[];
  models: M[];
  combos: C[];
  settings: AppSettings | null;
  loaded: boolean;
  workspaceRoot: string;
  reload: () => Promise<void>;
  setProviders: Dispatch<SetStateAction<P[]>>;
  setModels: Dispatch<SetStateAction<M[]>>;
  setCombos: Dispatch<SetStateAction<C[]>>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  providerById: (id: string) => P | undefined;
  readyModels: (type: string) => M[];
};

const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => {
  const c = useContext(AppCtx);
  if (!c) throw new Error("useApp outside provider");
  return c;
};

type Bootstrap = { providers: P[]; models: M[]; combos: C[]; settings: AppSettings; workspaceRoot: string };

export function AppDataProvider({ children }: { children: ReactNode }) {
  const [providers, setProviders] = useState<P[]>([]);
  const [models, setModels] = useState<M[]>([]);
  const [combos, setCombos] = useState<C[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [workspaceRoot, setRoot] = useState("");

  // Pure fetch – no state updates – so both the initial load and `reload` share one code path.
  const fetchBootstrap = useCallback(() => api<Bootstrap>("/api/bootstrap"), []);

  const applyBootstrap = useCallback((d: Bootstrap) => {
    setProviders(d.providers);
    setModels(d.models);
    setCombos(d.combos);
    setSettings(d.settings);
    setRoot(d.workspaceRoot);
    setLoaded(true);
  }, []);

  const reload = useCallback(async () => {
    applyBootstrap(await fetchBootstrap());
  }, [fetchBootstrap, applyBootstrap]);

  useEffect(() => {
    let alive = true;
    fetchBootstrap()
      .then((d) => {
        if (alive) applyBootstrap(d);
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [fetchBootstrap, applyBootstrap]);

  useEffect(() => {
    if (settings) document.documentElement.dataset.theme = settings.theme === "light" ? "light" : "dark";
  }, [settings]);

  // The Media Studio can discover new provider models on its own. When that happens the
  // catalogue is refetched so every picker in the app sees them straight away.
  useEffect(() => {
    const onModels = () => {
      void reload();
    };
    window.addEventListener("aethryn:models", onModels);
    return () => window.removeEventListener("aethryn:models", onModels);
  }, [reload]);

  const saveSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((s) => (s ? { ...s, ...patch } : s));
    const s = await api<AppSettings>("/api/settings", { method: "PATCH", json: patch });
    setSettings(s);
  }, []);

  const value = useMemo<Ctx>(() => {
    const pm = new Map(providers.map((p) => [p.id, p]));
    return {
      providers, models, combos, settings, loaded, workspaceRoot, reload, setProviders, setModels, setCombos, saveSettings,
      providerById: (id) => pm.get(id),
      readyModels: (type) => models.filter((m) => m.type === type && m.enabled && pm.get(m.providerId)?.enabled && (!pm.get(m.providerId)!.requiresKey || pm.get(m.providerId)!.apiKey)),
    };
  }, [providers, models, combos, settings, loaded, workspaceRoot, reload, saveSettings]);

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}
