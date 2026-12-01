"use client";
/* eslint-disable @next/next/no-img-element -- The images here are the user's own files: data
   URLs from a paste or a drop, and files served by the media API. next/image cannot
   optimise either of them, and it would only add a proxy in front of the app. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Film, ImageIcon, Wand2, Sparkles, Upload, X, Download, Heart, Trash2, Play, Copy, RefreshCw, Shuffle, Search, Layers, Scissors, FastForward, Check, Pause, AlertTriangle, Plus, Link2 } from "lucide-react";
import { Disclosure } from "./icons";
import { useApp } from "./AppData";
import { ModelPicker } from "./ModelPicker";
import { Modal, PanelToggle, SearchBox, Spinner, Tabs, Toggle, cx, useToast } from "./ui";
import { api, clientLog, copyText, useLocalStorage } from "@/lib/client";
import type { MediaItem } from "@/lib/types";

const ASPECTS_IMG = [["1:1", "Square"], ["4:3", "Classic"], ["3:4", "Portrait"], ["16:9", "Wide"], ["9:16", "Story"], ["3:2", "Photo"], ["21:9", "Cinema"]];
const ASPECTS_VID = [["16:9", "Landscape"], ["9:16", "Vertical"], ["1:1", "Square"], ["4:3", "Classic"], ["21:9", "Cinema"]];
const IMG_STYLES = ["Photorealistic", "Cinematic", "Anime", "3D render", "Watercolor", "Oil painting", "Pixel art", "Logo design", "Isometric", "Cyberpunk", "Minimalist", "Studio product shot"];
const VID_STYLES = ["Cinematic", "Documentary", "Anime", "3D animation", "Time-lapse", "Slow motion", "Vintage film", "Hyperreal", "Claymation"];
const CAMERAS = ["Static shot", "Slow pan left", "Slow pan right", "Push in", "Pull out", "Dolly zoom", "Orbit around subject", "Handheld", "Drone aerial", "Tilt up", "Tracking shot", "FPV fly-through"];
const DURATIONS = [4, 5, 6, 8, 10, 12, 15];

const fileUrl = (i: MediaItem, dl?: boolean) => `/api/media/file/${i.file}${dl ? `?download=${encodeURIComponent(`aethryn-${i.id.slice(0, 8)}.${i.file.split(".").pop()}`)}` : ""}`;
const toDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(b); });
async function urlToDataUrl(url: string) { const r = await fetch(url); return toDataUrl(await r.blob()); }
async function fileToRef(f: File) {
  if (f.type.startsWith("image/")) {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.92);
  }
  throw new Error("Unsupported file");
}
function frameFromVideo(src: string, which: "first" | "last"): Promise<string> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous"; v.src = src;
    v.onerror = () => reject(new Error("Could not load the video to extract a frame."));
    v.onloadedmetadata = () => { v.currentTime = which === "first" ? 0.05 : Math.max(0, v.duration - 0.08); };
    v.onseeked = () => {
      const c = document.createElement("canvas");
      c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext("2d")!.drawImage(v, 0, 0);
      resolve(c.toDataURL("image/jpeg", 0.92));
    };
  });
}

type Params = { prompt?: string; negative?: string; aspect?: string; seed?: number; duration?: number; resolution?: string; audio?: boolean; quality?: string; steps?: number; guidance?: number };

export function Studio() {
  const { readyModels, settings } = useApp();
  const toast = useToast();
  const [kind, setKind] = useLocalStorage<"image" | "video">("aeth.st.kind", "image");
  const [vmode, setVmode] = useState<"t2v" | "i2v" | "extend">("t2v");
  const [items, setItems] = useState<MediaItem[]>([]);
  const [filter, setFilter] = useState<"all" | "image" | "video" | "fav">("all");
  const [q, setQ] = useState("");
  const [panel, setPanel] = useLocalStorage("aeth.st.panel", true);
  const [mView, setMView] = useState<"create" | "library">("create");
  const [imgModel, setImgModel] = useLocalStorage("aeth.st.imgmodel", "");
  const [vidModel, setVidModel] = useLocalStorage("aeth.st.vidmodel", "");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [showNeg, setShowNeg] = useState(false);
  const [aspect, setAspect] = useState("1:1");
  const [count, setCount] = useState(1);
  const [seed, setSeed] = useState("");
  const [style, setStyle] = useState("");
  const [camera, setCamera] = useState("");
  const [duration, setDuration] = useState(5);
  const [resolution, setResolution] = useState("720p");
  const [collections, setCollections] = useState<{ id: string; name: string; files: number }[]>([]);
  const [collection, setCollection] = useLocalStorage("aeth.st.collection", "");
  const [colName, setColName] = useState("");
  const [audio, setAudio] = useState(true);
  const [quality, setQuality] = useState("auto");
  const [steps, setSteps] = useState("");
  const [guidance, setGuidance] = useState("");
  const [refs, setRefs] = useState<string[]>([]);
  const [endFrame, setEndFrame] = useState("");
  const [extendSrc, setExtendSrc] = useState<MediaItem | null>(null);
  const [extendUpload, setExtendUpload] = useState<{ url: string; name: string } | null>(null);
  const [view, setView] = useState<MediaItem | null>(null);
  const [picker, setPicker] = useState<null | "ref" | "end" | "extend">(null);
  const [busy, setBusy] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [adv, setAdv] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const vidRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => { try { setItems(await api<MediaItem[]>("/api/media", { quiet: true })); } catch { /* */ } }, []);
  useEffect(() => {
    const t = setTimeout(() => load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  /* Auto-fetch the live model catalogue of every enabled provider so the image and video
     sections always list what the providers can actually do. The endpoints are configured
     automatically first, which is what makes a newly added provider work without typing a
     single path. */
  const [fetching, setFetching] = useState(false);
  const refreshModels = useCallback(async (silent = false) => {
    setFetching(true);
    try {
      const r = await api<{ refreshed: number; added: number; failed: number }>("/api/providers/fetch-all", { json: { autoEndpoints: true }, quiet: true });
      if (!silent && r.added > 0) toast(`Discovered ${r.added} new model${r.added === 1 ? "" : "s"} across ${r.refreshed} provider${r.refreshed === 1 ? "" : "s"}`);
      else if (!silent && r.failed > 0) toast(`${r.failed} provider${r.failed === 1 ? "" : "s"} could not be reached`, "info");
      else if (!silent) toast("Model catalogue is up to date");
      window.dispatchEvent(new CustomEvent("aethryn:models"));
    } catch (e) {
      if (!silent) toast((e as Error).message, "err");
    } finally {
      setFetching(false);
    }
  }, [toast]);
  useEffect(() => {
    // Once per browser session – the catalogue does not change every minute.
    if (sessionStorage.getItem("aeth.st.fetched")) return;
    sessionStorage.setItem("aeth.st.fetched", "1");
    const t = setTimeout(() => void refreshModels(true), 900);
    return () => clearTimeout(t);
  }, [refreshModels]);
  const active = items.some((i) => i.status === "pending" || i.status === "running");
  useEffect(() => { if (!active) return; const t = setInterval(load, 2500); return () => clearInterval(t); }, [active, load]);
  useEffect(() => {
    const t = setTimeout(() => setAspect(kind === "image" ? "1:1" : "16:9"), 0);
    return () => clearTimeout(t);
  }, [kind]);
  useEffect(() => {
    if (!view) return;
    const t = setTimeout(() => setView((v) => items.find((i) => i.id === v?.id) ?? v), 0);
    return () => clearTimeout(t);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const model = kind === "image" ? imgModel || settings?.defaultImageModel || "auto" : vidModel || settings?.defaultVideoModel || "auto";
  const noModels = readyModels(kind).length === 0;

  const shown = useMemo(() => items.filter((i) => (filter === "all" || (filter === "fav" ? i.favorite : i.kind === filter)) && (!q || i.prompt.toLowerCase().includes(q.toLowerCase()) || i.model.toLowerCase().includes(q.toLowerCase()))), [items, filter, q]);

  const addRefs = async (files: File[]) => {
    for (const f of files) {
      try { const d = await fileToRef(f); setRefs((r) => [...r, d].slice(0, 4)); } catch { toast(`${f.name}: only images can be used as references`, "err"); }
    }
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => { const fs = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/")); if (fs.length && !(e.target as HTMLElement)?.closest?.("input,textarea[data-nopaste]")) addRefs(fs); };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  const enhance = async () => {
    if (!prompt.trim()) return toast("Write a short idea first", "info");
    setEnhancing(true);
    try { const r = await api<{ text: string; model: string }>("/api/complete", { json: { task: "enhance", text: prompt, kind } }); setPrompt(r.text); toast(`Enhanced by ${r.model}`); } catch { /* logged */ }
    setEnhancing(false);
  };

  const loadCollections = useCallback(async () => {
    try {
      const r = await api<{ projects: { id: string; name: string; files: number }[] }>("/api/projects?kind=media", { quiet: true });
      setCollections(r.projects ?? []);
    } catch {
      /* the studio works without collections */
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void loadCollections(), 0);
    return () => clearTimeout(t);
  }, [loadCollections]);

  const createCollection = async (name: string) => {
    if (!name.trim()) return;
    try {
      const r = await api<{ project: { id: string; name: string } }>("/api/projects", { method: "POST", json: { action: "create", name: name.trim(), kind: "media" } });
      await loadCollections();
      setCollection(r.project.id);
      setColName("");
      toast(`Collection “${r.project.name}” created`, "ok");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };

  const submit = async (override?: { prompt: string; params: Params; parentId?: string; refs?: string[]; end?: string; model?: string; count?: number }) => {
    const p = override?.prompt ?? prompt.trim();
    if (!p) return toast("Write a prompt first", "info");
    setBusy(true);
    try {
      let startRefs = override?.refs ?? refs;
      let parentId = override?.parentId ?? "";
      if (!override && kind === "video") {
        if (vmode === "extend") {
          const src = extendSrc ? fileUrl(extendSrc) : extendUpload?.url;
          if (!src) { setBusy(false); return toast("Choose a video to extend", "info"); }
          toast("Extracting the last frame…", "info");
          startRefs = [await frameFromVideo(src, "last")];
          parentId = extendSrc?.id ?? "";
        } else if (vmode === "t2v") startRefs = [];
        else if (!startRefs.length) { setBusy(false); return toast("Add a start image for Image → Video", "info"); }
      }
      const full = [p, !override && style ? `${style} style` : "", !override && camera && kind === "video" ? `Camera: ${camera}` : ""].filter(Boolean).join(", ");
      const base = override?.params ?? {
        negative: negative || undefined, aspect, seed: seed ? Number(seed) : undefined,
        ...(kind === "video" ? { duration, resolution, audio } : { quality: quality === "auto" ? undefined : quality, steps: steps ? Number(steps) : undefined, guidance: guidance ? Number(guidance) : undefined }),
      };
      await api("/api/media", { json: { kind, model: override?.model ?? model, count: override?.count ?? (kind === "image" ? count : 1), parentId, collection: override ? "" : collection, params: { ...base, prompt: full, refImages: startRefs, endImage: override?.end ?? (endFrame || undefined) } } });
      toast(kind === "image" ? "Generating…" : "Video job started – it keeps running in the background");
      setMView("library");
      await load();
    } catch (e) { clientLog("error", "studio", (e as Error).message); }
    setBusy(false);
  };

  const reuse = (i: MediaItem) => {
    const p = i.params as Params;
    setKind(i.kind as "image" | "video");
    setPrompt(i.prompt); setNegative(p.negative ?? ""); if (p.aspect) setAspect(p.aspect); setSeed(p.seed != null ? String(p.seed) : "");
    if (i.kind === "video") { if (p.duration) setDuration(p.duration); if (p.resolution) setResolution(p.resolution); }
    setView(null); setMView("create"); setPanel(true);
    toast("Settings loaded");
  };
  const asImageRef = async (i: MediaItem, as: "ref" | "start" | "end") => {
    try {
      const d = i.kind === "video" ? await frameFromVideo(fileUrl(i), as === "end" ? "last" : "last") : await urlToDataUrl(fileUrl(i));
      if (as === "end") setEndFrame(d);
      else { setRefs((r) => [...r, d].slice(0, 4)); if (as === "start") { setKind("video"); setVmode("i2v"); } }
      setView(null); setMView("create"); setPanel(true);
      toast(as === "end" ? "Set as end frame" : as === "start" ? "Set as video start frame" : "Added as reference");
    } catch (e) { toast((e as Error).message, "err"); }
  };
  const extend = (i: MediaItem) => { setKind("video"); setVmode("extend"); setExtendSrc(i); setExtendUpload(null); setPrompt(""); setView(null); setMView("create"); setPanel(true); toast("Describe what happens next, then press Extend"); };
  const variation = (i: MediaItem) => { const p = i.params as Params; submit({ prompt: i.prompt, params: { ...p, seed: Math.floor(Math.random() * 1e9) }, model: i.requestedModel || undefined, count: 1 }); };
  const del = async (i: MediaItem) => { if (!confirm("Delete this item permanently?")) return; await api(`/api/media/${i.id}`, { method: "DELETE" }); setItems((x) => x.filter((y) => y.id !== i.id)); setView(null); };
  const fav = async (i: MediaItem) => { setItems((x) => x.map((y) => (y.id === i.id ? { ...y, favorite: !y.favorite } : y))); await api(`/api/media/${i.id}`, { method: "PATCH", json: { favorite: !i.favorite } }); };

  const Panel = (
    <div className="flex h-full min-h-0 flex-col bg-bg2">
      <div className="p-4 pb-2">
        <Tabs value={kind} onChange={(v) => setKind(v)} tabs={[{ id: "image", label: <><ImageIcon size={14} /> Image</> }, { id: "video", label: <><Film size={14} /> Video</> }]} />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        {noModels && <div className="flex gap-2 rounded-xl bg-warn/10 p-3 text-[12.5px] text-warn"><AlertTriangle size={15} className="mt-0.5 flex-none" /><span>No {kind} models are ready. Enable <b>Pollinations</b> (free, no key){kind === "video" ? ", fal.ai, Replicate or OpenAI" : " or add a key for Together / OpenAI / fal"} in Providers.</span></div>}
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="label !mb-0">Model</label>
            <button className="btn btn-ghost btn-sm !h-6 !px-2 text-[10.5px]" onClick={() => void refreshModels()} disabled={fetching} title="Fetch the live model list from every enabled provider">
              <RefreshCw size={11} className={fetching ? "animate-spin" : ""} /> {fetching ? "Scanning…" : "Refresh models"}
            </button>
          </div>
          <ModelPicker type={kind} value={model} onChange={kind === "image" ? setImgModel : setVidModel} className="w-full [&>button]:w-full [&>button]:justify-between" />
        </div>

        {kind === "video" && (
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-panel p-1 ring-1 ring-line">
            {([["t2v", "Text → Video", Wand2], ["i2v", "Image → Video", ImageIcon], ["extend", "Extend", FastForward]] as const).map(([id, l, I]) => (
              <button key={id} onClick={() => setVmode(id)} className={cx("flex flex-col items-center gap-1 rounded-lg px-1 py-2 text-[11.5px] font-semibold", vmode === id ? "bg-accent/15 text-accent2" : "text-muted hover:text-fg")}><I size={15} />{l}</button>
            ))}
          </div>
        )}

        <div>
          <div className="mb-1.5 flex items-center justify-between"><label className="label !mb-0">{kind === "video" && vmode === "extend" ? "What happens next?" : "Prompt"}</label>
            <button className="btn btn-sm btn-ghost !text-accent2" onClick={enhance} disabled={enhancing}>{enhancing ? <Spinner size={12} /> : <Sparkles size={13} />} Enhance</button></div>
          <textarea className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }} placeholder={kind === "image" ? "A lone astronaut walking through a neon-lit bazaar, volumetric light, 35mm…" : "A slow drone shot over misty mountains at sunrise, golden light…"} />
          <button className="mt-1.5 text-[11.5px] text-faint hover:text-fg" onClick={() => setShowNeg(!showNeg)}>{showNeg ? "− Hide" : "+ Add"} negative prompt</button>
          {showNeg && <input className="input mt-1.5" value={negative} onChange={(e) => setNegative(e.target.value)} placeholder="blurry, low quality, watermark, extra fingers…" />}
        </div>

        <div>
          <label className="label">Style</label>
          <div className="flex flex-wrap gap-1.5">{(kind === "image" ? IMG_STYLES : VID_STYLES).map((s) => <button key={s} onClick={() => setStyle(style === s ? "" : s)} className={cx("rounded-full px-2.5 py-1 text-[11.5px] font-medium ring-1 transition", style === s ? "bg-accent/15 text-accent2 ring-accent/40" : "bg-panel text-muted ring-line hover:text-fg")}>{s}</button>)}</div>
        </div>

        {kind === "video" && vmode !== "extend" && (
          <div><label className="label">Camera motion</label><div className="flex flex-wrap gap-1.5">{CAMERAS.map((s) => <button key={s} onClick={() => setCamera(camera === s ? "" : s)} className={cx("rounded-full px-2.5 py-1 text-[11.5px] font-medium ring-1 transition", camera === s ? "bg-violet-500/15 text-violet-300 ring-violet-400/40" : "bg-panel text-muted ring-line hover:text-fg")}>{s}</button>)}</div></div>
        )}

        {/* attachments */}
        {(kind === "image" || (kind === "video" && vmode === "i2v")) && (
          <div>
            <label className="label">{kind === "image" ? "Reference images (optional)" : "Start frame"}</label>
            <div className="flex flex-wrap gap-2">
              {refs.map((r, i) => <div key={i} className="group relative h-16 w-16 overflow-hidden rounded-xl ring-1 ring-line2"><img src={r} alt="" className="h-full w-full object-cover" /><button className="absolute right-0.5 top-0.5 rounded-full bg-black/70 p-0.5" onClick={() => setRefs(refs.filter((_, k) => k !== i))}><X size={12} /></button></div>)}
              {refs.length < (kind === "image" ? 4 : 1) && (
                <>
                  <button className="grid h-16 w-16 place-items-center rounded-xl text-faint ring-1 ring-dashed ring-line2 hover:text-fg" onClick={() => fileRef.current?.click()} title="Upload / paste image"><Upload size={16} /></button>
                  <button className="grid h-16 w-16 place-items-center rounded-xl text-faint ring-1 ring-dashed ring-line2 hover:text-fg" onClick={() => setPicker("ref")} title="Pick from library"><Layers size={16} /></button>
                </>
              )}
            </div>
            <div className="hint">Upload, paste a screenshot (Ctrl+V) or pick a generated image.{kind === "image" ? " Used for image-to-image / edits on models that support it (e.g. gpt-image-1, fal Kontext)." : ""}</div>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addRefs([...(e.target.files ?? [])]); e.target.value = ""; }} />
          </div>
        )}
        {kind === "video" && vmode === "i2v" && (
          <div>
            <label className="label">End frame (optional)</label>
            {endFrame ? <div className="relative h-16 w-16 overflow-hidden rounded-xl ring-1 ring-line2"><img src={endFrame} alt="" className="h-full w-full object-cover" /><button className="absolute right-0.5 top-0.5 rounded-full bg-black/70 p-0.5" onClick={() => setEndFrame("")}><X size={12} /></button></div> : (
              <div className="flex gap-2"><button className="grid h-16 w-16 place-items-center rounded-xl text-faint ring-1 ring-dashed ring-line2 hover:text-fg" onClick={() => endRef.current?.click()}><Upload size={16} /></button><button className="grid h-16 w-16 place-items-center rounded-xl text-faint ring-1 ring-dashed ring-line2 hover:text-fg" onClick={() => setPicker("end")}><Layers size={16} /></button></div>
            )}
            <input ref={endRef} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setEndFrame(await fileToRef(f)); e.target.value = ""; }} />
          </div>
        )}
        {kind === "video" && vmode === "extend" && (
          <div>
            <label className="label">Video to extend</label>
            {extendSrc || extendUpload ? (
              <div className="flex items-center gap-3 rounded-xl bg-panel p-2 ring-1 ring-line"><video src={extendSrc ? fileUrl(extendSrc) : extendUpload!.url} className="h-16 w-24 rounded-lg object-cover" muted /><div className="min-w-0 flex-1 text-[12px]"><div className="truncate font-medium">{extendSrc ? extendSrc.prompt : extendUpload!.name}</div><div className="text-faint">The final frame becomes the start of the new clip.</div></div><button className="btn btn-ghost btn-icon btn-sm" onClick={() => { setExtendSrc(null); setExtendUpload(null); }}><X size={14} /></button></div>
            ) : (
              <div className="flex gap-2"><button className="btn flex-1" onClick={() => setPicker("extend")}><Layers size={14} /> From library</button><button className="btn flex-1" onClick={() => vidRef.current?.click()}><Upload size={14} /> Upload video</button></div>
            )}
            <input ref={vidRef} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) { setExtendUpload({ url: URL.createObjectURL(f), name: f.name }); setExtendSrc(null); } e.target.value = ""; }} />
          </div>
        )}

        <div>
          <label className="label">Aspect ratio</label>
          <div className="flex flex-wrap gap-1.5">{(kind === "image" ? ASPECTS_IMG : ASPECTS_VID).map(([a, n]) => { const [w, h] = a.split(":").map(Number); return <button key={a} onClick={() => setAspect(a)} className={cx("flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px] font-semibold ring-1 transition", aspect === a ? "bg-accent/15 text-accent2 ring-accent/40" : "bg-panel text-muted ring-line hover:text-fg")}><span className="rounded-[3px] border border-current" style={{ width: w >= h ? 16 : (16 * w) / h, height: h >= w ? 16 : (16 * h) / w }} />{a}<span className="hidden font-normal opacity-60 sm:inline">{n}</span></button>; })}</div>
        </div>

        {kind === "video" ? (
          <>
            <div><div className="mb-1.5 flex justify-between"><label className="label !mb-0">Duration</label><span className="text-[12px] font-semibold text-accent2">{duration}s</span></div><div className="flex flex-wrap gap-1.5">{DURATIONS.map((d) => <button key={d} onClick={() => setDuration(d)} className={cx("rounded-lg px-3 py-1.5 text-[12px] font-semibold ring-1", duration === d ? "bg-accent/15 text-accent2 ring-accent/40" : "bg-panel text-muted ring-line")}>{d}s</button>)}</div></div>
            <div className="grid grid-cols-2 gap-3"><div><label className="label">Resolution</label><select className="input" value={resolution} onChange={(e) => setResolution(e.target.value)}><option>480p</option><option>720p</option><option>1080p</option></select></div><label className="flex items-end justify-between rounded-xl bg-panel px-3 py-2 text-[12.5px] ring-1 ring-line">Audio<Toggle small on={audio} onChange={setAudio} /></label></div>
          </>
        ) : (
          <div><div className="mb-1.5 flex justify-between"><label className="label !mb-0">Images</label><span className="text-[12px] font-semibold text-accent2">{count}</span></div><div className="flex gap-1.5">{[1, 2, 3, 4].map((n) => <button key={n} onClick={() => setCount(n)} className={cx("h-9 flex-1 rounded-lg text-[13px] font-semibold ring-1", count === n ? "bg-accent/15 text-accent2 ring-accent/40" : "bg-panel text-muted ring-line")}>{n}</button>)}</div></div>
        )}

        <button className="flex w-full items-center justify-between text-[12px] font-semibold text-muted" onClick={() => setAdv(!adv)}>Advanced<Disclosure open={adv} size={14} className="text-faint" /></button>
        {adv && (
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Seed</label><div className="flex gap-1.5"><input className="input" inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, ""))} placeholder="random" /><button className="btn btn-icon" onClick={() => setSeed(String(Math.floor(Math.random() * 1e9)))}><Shuffle size={14} /></button></div></div>
            {kind === "image" && <div><label className="label">Quality</label><select className="input" value={quality} onChange={(e) => setQuality(e.target.value)}><option value="auto">Auto</option><option value="standard">Standard</option><option value="hd">HD</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></div>}
            {kind === "image" && <div><label className="label">Steps</label><input className="input" inputMode="numeric" value={steps} onChange={(e) => setSteps(e.target.value.replace(/\D/g, ""))} placeholder="model default" /></div>}
            {kind === "image" && <div><label className="label">Guidance</label><input className="input" inputMode="decimal" value={guidance} onChange={(e) => setGuidance(e.target.value.replace(/[^\d.]/g, ""))} placeholder="model default" /></div>}
          </div>
        )}
      </div>
      <div className="p-4 pt-2">
        <div className="mb-2.5">
          <label className="label">Save into collection</label>
          <div className="flex gap-1.5">
            <select className="input flex-1" value={collection} onChange={(e) => setCollection(e.target.value)}>
              <option value="">Just the library</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.files ? ` (${c.files})` : ""}</option>
              ))}
            </select>
            <button className="btn btn-icon" title="New collection" onClick={() => setColName(window.prompt("Name for the new collection") ?? "")}><Plus size={14} /></button>
          </div>
          {collection && <div className="hint">Every generated file is copied into that folder in the workspace, next to the prompt that made it.</div>}
        </div>
        <button className="btn btn-primary !h-11 w-full !text-[14px]" disabled={busy || noModels} onClick={() => submit()}>{busy ? <Spinner /> : kind === "video" && vmode === "extend" ? <FastForward size={16} /> : <Wand2 size={16} />}{kind === "video" ? (vmode === "extend" ? "Extend video" : "Generate video") : `Generate ${count > 1 ? count + " images" : "image"}`}</button>
        <div className="mt-1.5 text-center text-[10.5px] text-faint">Auto-fallback across enabled {kind} models · Ctrl/⌘+Enter</div>
      </div>
    </div>
  );

  const Library = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 p-4 pb-2">
        <Tabs value={filter} onChange={setFilter} tabs={[{ id: "all", label: `All ${items.length}` }, { id: "image", label: "Images" }, { id: "video", label: "Videos" }, { id: "fav", label: <><Heart size={12} /> Favorites</> }]} />
        <SearchBox value={q} onChange={setQ} placeholder="Search prompts or models…" className="ml-auto w-full sm:w-64" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pt-2">
        {!shown.length ? (
          <div className="grid h-full min-h-[320px] place-items-center text-center"><div><div className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-3xl bg-gradient-to-br from-emerald-400/20 to-violet-500/20 text-accent2"><Clapperboard size={28} /></div><div className="text-[15px] font-semibold">{items.length ? "Nothing matches" : "Your studio is empty"}</div><div className="mt-1 max-w-xs text-[12.5px] text-muted">{items.length ? "Try another filter." : "Describe an image or a video on the left – results appear here and are saved to your library."}</div></div></div>
        ) : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">{shown.map((i) => <Card key={i.id} i={i} onOpen={() => setView(i)} onFav={() => fav(i)} onRetry={() => submit({ prompt: i.prompt, params: i.params as Params, model: i.requestedModel || undefined, count: 1 })} onDel={() => del(i)} />)}</div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none items-center gap-3 px-4 py-2.5 md:hidden"><Tabs value={mView} onChange={setMView} tabs={[{ id: "create", label: "Create" }, { id: "library", label: <>Library {active && <Spinner size={11} />}</> }]} /></div>
      <div className="flex min-h-0 flex-1">
        <div className={cx("relative flex-none md:block", mView === "create" ? "block w-full" : "hidden", panel ? "md:w-[400px]" : "md:w-0")} style={{ transition: "width .2s" }}>
          <div className={cx("h-full overflow-hidden", !panel && "md:invisible")}>{Panel}</div>
          <PanelToggle side="left" open={panel} onClick={() => setPanel(!panel)} label="create panel" className="absolute -right-[13px] top-5 z-30 hidden md:grid" />
        </div>
        <div className={cx("min-w-0 flex-1 md:block", mView === "library" ? "block" : "hidden")}>{Library}</div>
      </div>

      {view && <Viewer item={view} all={items} onClose={() => setView(null)} onSelect={setView} onReuse={reuse} onRef={(i) => asImageRef(i, "ref")} onStart={(i) => asImageRef(i, "start")} onEnd={(i) => asImageRef(i, "end")} onExtend={extend} onVariation={variation} onFav={fav} onDel={del} />}
      <Modal open={!!picker} onClose={() => setPicker(null)} wide title={picker === "extend" ? "Choose a video to extend" : "Pick from your library"}>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {items.filter((i) => i.status === "done" && (picker === "extend" ? i.kind === "video" : i.kind === "image")).map((i) => (
            <button key={i.id} className="group relative aspect-square overflow-hidden rounded-xl ring-1 ring-line2 hover:ring-accent" onClick={async () => {
              if (picker === "extend") { setExtendSrc(i); setExtendUpload(null); }
              else { const d = await urlToDataUrl(fileUrl(i)); if (picker === "end") setEndFrame(d); else setRefs((r) => [...r, d].slice(0, kind === "image" ? 4 : 1)); }
              setPicker(null);
            }}>{i.kind === "image" ? <img src={fileUrl(i)} alt="" className="h-full w-full object-cover" /> : <video src={fileUrl(i)} className="h-full w-full object-cover" muted preload="metadata" />}</button>
          ))}
        </div>
        {!items.some((i) => i.status === "done" && i.kind === (picker === "extend" ? "video" : "image")) && <div className="py-10 text-center text-[13px] text-muted">Nothing here yet – generate some {picker === "extend" ? "videos" : "images"} first.</div>}
      </Modal>
    </div>
  );
}

function Card({ i, onOpen, onFav, onRetry, onDel }: { i: MediaItem; onOpen: () => void; onFav: () => void; onRetry: () => void; onDel: () => void }) {
  const vp = useRef<HTMLVideoElement>(null);
  const [ar, w, h] = [(i.params as Params).aspect ?? "1:1", 0, 0].flat() as [string, number, number];
  void w; void h;
  const [a, b] = ar.split(":").map(Number);
  return (
    <div className="group relative overflow-hidden rounded-2xl bg-panel ring-1 ring-line transition hover:ring-accent/40" onMouseEnter={() => vp.current?.play().catch(() => {})} onMouseLeave={() => { if (vp.current) { vp.current.pause(); vp.current.currentTime = 0; } }}>
      <div className="relative w-full cursor-pointer bg-panel2" style={{ aspectRatio: `${a || 1}/${b || 1}` }} onClick={i.status === "done" ? onOpen : undefined}>
        {i.status === "done" ? (i.kind === "image" ? <img src={fileUrl(i)} alt={i.prompt} loading="lazy" className="h-full w-full object-cover" /> : <video ref={vp} src={fileUrl(i)} className="h-full w-full object-cover" muted loop playsInline preload="metadata" />)
          : i.status === "error" ? <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center"><AlertTriangle size={20} className="text-danger" /><div className="line-clamp-4 text-[11px] text-red-300">{i.error}</div><button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onRetry(); }}><RefreshCw size={12} /> Retry</button></div>
          : <div className="flex h-full flex-col items-center justify-center gap-3 p-4"><div className="skeleton absolute inset-0 opacity-60" /><div className="relative flex flex-col items-center gap-2"><Spinner size={22} /><div className="text-[12px] font-semibold">{i.status === "pending" ? "Queued" : `Generating… ${i.progress}%`}</div></div><div className="absolute inset-x-3 bottom-3 h-1 overflow-hidden rounded-full bg-black/40"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.max(i.progress, 5)}%` }} /></div></div>}
        {i.kind === "video" && i.status === "done" && <span className="absolute left-2 top-2 rounded-lg bg-black/60 p-1.5 text-white backdrop-blur"><Play size={11} fill="currentColor" /></span>}
        {i.status === "done" && (
          <div className="absolute right-2 top-2 flex gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
            <button className="rounded-lg bg-black/60 p-1.5 text-white backdrop-blur hover:bg-black/80" onClick={(e) => { e.stopPropagation(); onFav(); }}><Heart size={13} className={i.favorite ? "fill-rose-500 text-rose-500" : ""} /></button>
            <a className="rounded-lg bg-black/60 p-1.5 text-white backdrop-blur hover:bg-black/80" href={fileUrl(i, true)} onClick={(e) => e.stopPropagation()}><Download size={13} /></a>
            <button className="rounded-lg bg-black/60 p-1.5 text-white backdrop-blur hover:bg-danger" onClick={(e) => { e.stopPropagation(); onDel(); }}><Trash2 size={13} /></button>
          </div>
        )}
        {i.status === "error" && <button className="absolute right-2 top-2 rounded-lg bg-black/60 p-1.5 text-white" onClick={onDel}><Trash2 size={13} /></button>}
      </div>
      <div className="p-2.5"><div className="line-clamp-2 text-[12px] leading-snug">{i.prompt}</div>{i.model && <div className="mt-1 truncate text-[10.5px] text-faint">{i.provider} · {i.model}</div>}</div>
    </div>
  );
}

/** Action button used by the media viewer. Declared at module scope so it is a stable component. */
function Act({ icon: I, label, onClick, primary }: { icon: typeof Copy; label: string; onClick: () => void; primary?: boolean }) {
  return (
    <button className={cx("btn", primary && "btn-primary")} onClick={onClick}>
      <I size={14} />
      {label}
    </button>
  );
}

function Viewer({ item, all, onClose, onSelect, onReuse, onRef, onStart, onEnd, onExtend, onVariation, onFav, onDel }: { item: MediaItem; all: MediaItem[]; onClose: () => void; onSelect: (i: MediaItem) => void; onReuse: (i: MediaItem) => void; onRef: (i: MediaItem) => void; onStart: (i: MediaItem) => void; onEnd: (i: MediaItem) => void; onExtend: (i: MediaItem) => void; onVariation: (i: MediaItem) => void; onFav: (i: MediaItem) => void; onDel: (i: MediaItem) => void }) {
  const toast = useToast();
  const [seq, setSeq] = useState<MediaItem[] | null>(null);
  const [si, setSi] = useState(0);
  const chain = useMemo(() => {
    if (item.kind !== "video") return [];
    const byId = new Map(all.map((x) => [x.id, x]));
    let root = item;
    while (root.parentId && byId.get(root.parentId)) root = byId.get(root.parentId)!;
    const out = [root];
    for (;;) { const next = all.filter((x) => x.parentId === out[out.length - 1].id && x.status === "done").sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))[0]; if (!next || out.includes(next)) break; out.push(next); }
    return out;
  }, [item, all]);
  const cur = seq ? seq[si] : item;
  const p = item.params as Params;
  return (
    <div className="fixed inset-0 z-[85] flex flex-col bg-black/90 backdrop-blur-md md:flex-row" onClick={onClose}>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-3 md:p-8" onClick={(e) => e.stopPropagation()}>
        <button className="absolute left-3 top-3 z-10 rounded-full bg-black/60 p-2 text-white hover:bg-black/80" onClick={onClose}><X size={18} /></button>
        {cur.kind === "image" ? <img src={fileUrl(cur)} alt={cur.prompt} className="max-h-full max-w-full rounded-2xl object-contain shadow-2xl" /> : <video key={cur.id} src={fileUrl(cur)} controls autoPlay={!!seq} loop={!seq} playsInline className="max-h-full max-w-full rounded-2xl shadow-2xl" onEnded={() => seq && si < seq.length - 1 && setSi(si + 1)} />}
        {seq && <div className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-[12px] text-white">Sequence {si + 1}/{seq.length}</div>}
      </div>
      <div className="max-h-[55dvh] w-full flex-none overflow-y-auto bg-solid p-5 md:max-h-none md:w-[380px]" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex flex-wrap gap-1.5"><span className="badge badge-green">{item.kind}</span><span className="badge">{item.provider} · {item.model}</span>{item.requestedModel && item.requestedModel !== "auto" && <span className="badge badge-blue">requested {item.requestedModel}</span>}</div>
        <p className="mb-1 whitespace-pre-wrap text-[13.5px] leading-relaxed">{item.prompt}</p>
        <div className="mb-4 flex flex-wrap gap-x-3 text-[11.5px] text-faint">{p.aspect && <span>{p.aspect}</span>}{p.duration && <span>{p.duration}s</span>}{p.resolution && <span>{p.resolution}</span>}{p.seed != null && <span>seed {p.seed}</span>}<span>{new Date(item.createdAt).toLocaleString()}</span></div>
        <div className="grid grid-cols-2 gap-2">
          <a className="btn btn-primary" href={fileUrl(item, true)}><Download size={14} />Download</a>
          <Act icon={Copy} label="Copy prompt" onClick={() => { copyText(item.prompt); toast("Prompt copied"); }} />
          <Act icon={Heart} label={item.favorite ? "Unfavorite" : "Favorite"} onClick={() => onFav(item)} />
          <Act icon={RefreshCw} label="Reuse settings" onClick={() => onReuse(item)} />
          <Act icon={Shuffle} label="Variation" onClick={() => { onVariation(item); toast("Variation queued"); onClose(); }} />
          {item.kind === "image" ? (<><Act icon={Film} label="Animate → video" onClick={() => onStart(item)} /><Act icon={ImageIcon} label="Use as reference" onClick={() => onRef(item)} /></>) : (<><Act icon={FastForward} label="Extend video" onClick={() => onExtend(item)} /><Act icon={Scissors} label="Last frame → start" onClick={() => onStart(item)} /><Act icon={Link2} label="Last frame → end" onClick={() => onEnd(item)} /></>)}
          <button className="btn btn-danger" onClick={() => onDel(item)}><Trash2 size={14} />Delete</button>
        </div>
        {item.kind === "video" && chain.length > 1 && (
          <div className="mt-5"><div className="mb-2 flex items-center justify-between"><span className="text-[12px] font-semibold">Extension timeline · {chain.length} clips</span>
            <button className="btn btn-sm" onClick={() => { if (seq) { setSeq(null); } else { setSeq(chain); setSi(0); } }}>{seq ? <><Pause size={12} /> Stop</> : <><Play size={12} /> Play all</>}</button></div>
            <div className="flex gap-1.5 overflow-x-auto pb-1">{chain.map((c, k) => <button key={c.id} onClick={() => { setSeq(null); onSelect(c); }} className={cx("relative h-14 w-24 flex-none overflow-hidden rounded-lg ring-1", c.id === item.id ? "ring-2 ring-accent" : "ring-line2")}><video src={fileUrl(c)} className="h-full w-full object-cover" muted preload="metadata" /><span className="absolute bottom-0.5 left-1 text-[10px] font-bold text-white drop-shadow">{k + 1}</span></button>)}</div>
          </div>
        )}
        {item.kind === "video" && <div className="mt-4 flex items-start gap-2 rounded-xl bg-panel2 p-3 text-[11.5px] text-muted"><Check size={13} className="mt-0.5 flex-none text-accent2" />Extending captures this clip&apos;s final frame as the next clip&apos;s start, keeping motion and subject continuous.</div>}
        <Plus size={0} className="hidden" /><Search size={0} className="hidden" /><Layers size={0} className="hidden" />
      </div>
    </div>
  );
}
