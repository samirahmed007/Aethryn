"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Download, Check, Share, PlusSquare } from "lucide-react";
import { Modal, useToast } from "./ui";

type BIPE = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
type Ctx = { canInstall: boolean; installed: boolean; ios: boolean; install: () => Promise<void> };
const C = createContext<Ctx>({ canInstall: false, installed: false, ios: false, install: async () => {} });
export const useInstall = () => useContext(C);

export function PWAProvider({ children }: { children: ReactNode }) {
  const [evt, setEvt] = useState<BIPE | null>(null);
  const [installed, setInstalled] = useState(false);
  const [ios, setIos] = useState(false);
  const [help, setHelp] = useState(false);
  const toast = useToast();

  useEffect(() => {
    // Deferred so the platform detection does not run inside the effect body.
    const t = setTimeout(() => {
      setIos(/iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent));
      const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone;
      setInstalled(!!standalone);
    }, 0);
    const bip = (e: Event) => {
      e.preventDefault();
      setEvt(e as BIPE);
    };
    const done = () => {
      setInstalled(true);
      setEvt(null);
      toast("Aethryn installed 🎉");
    };
    window.addEventListener("beforeinstallprompt", bip);
    window.addEventListener("appinstalled", done);
    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    return () => {
      clearTimeout(t);
      window.removeEventListener("beforeinstallprompt", bip);
      window.removeEventListener("appinstalled", done);
    };
  }, [toast]);

  const install = async () => {
    if (evt) {
      await evt.prompt();
      const c = await evt.userChoice;
      if (c.outcome === "accepted") setInstalled(true);
      setEvt(null);
    } else setHelp(true);
  };

  return (
    <C.Provider value={{ canInstall: !!evt, installed, ios, install }}>
      {children}
      <Modal open={help} onClose={() => setHelp(false)} title="Install Aethryn">
        <div className="space-y-3 text-[13px] text-muted">
          {ios ? (
            <>
              <p className="flex items-center gap-2"><Share size={16} className="text-accent2" /> Tap the <b className="text-fg">Share</b> button in Safari.</p>
              <p className="flex items-center gap-2"><PlusSquare size={16} className="text-accent2" /> Choose <b className="text-fg">Add to Home Screen</b>.</p>
            </>
          ) : (
            <>
              <p>Your browser hasn&apos;t offered the install prompt yet. You can still install manually:</p>
              <ul className="list-disc space-y-1 pl-5">
                <li><b className="text-fg">Chrome / Edge (desktop):</b> click the install icon in the address bar, or menu → <i>Install Aethryn</i>.</li>
                <li><b className="text-fg">Android Chrome:</b> menu ⋮ → <i>Install app</i> / <i>Add to Home screen</i>.</li>
                <li>PWA install requires HTTPS or <code>localhost</code>.</li>
              </ul>
            </>
          )}
        </div>
      </Modal>
    </C.Provider>
  );
}

export function InstallButton({ className, compact }: { className?: string; compact?: boolean }) {
  const { installed, install } = useInstall();
  if (installed) return <span className={`badge badge-green ${className ?? ""}`}><Check size={12} /> Installed</span>;
  return (
    <button className={`btn btn-primary ${compact ? "btn-sm" : ""} ${className ?? ""}`} onClick={install}>
      <Download size={14} /> Install app
    </button>
  );
}
