import path from "node:path";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { eq } from "drizzle-orm";
import { addLog, recordRequest } from "./store";
import { authHeaders, classify, joinUrl, providerUrl, resolvePlan, sleep, type Kind, type Provider, type Target } from "./router";
import { getStore } from "./ws-store";

/**
 * Generated media is kept in the workspace store under its own root, not in a folder next to the
 * code. The store is the disk on a self-hosted install and the database on a serverless host:
 * a serverless deployment cannot write into its own folder, and two instances never share a disk.
 */
export const MEDIA_ROOT = "studio:generated";
const mediaName = (file: string) => path.basename(file);
export async function writeMedia(file: string, data: Buffer) {
  await getStore().write(MEDIA_ROOT, mediaName(file), data);
}
export async function readMedia(file: string): Promise<Buffer | null> {
  return getStore().read(MEDIA_ROOT, mediaName(file));
}
export async function removeMedia(file: string) {
  await getStore().remove(MEDIA_ROOT, mediaName(file)).catch(() => {});
}

export type MediaParams = {
  prompt: string;
  negative?: string;
  aspect?: string; // "16:9"
  width?: number;
  height?: number;
  seed?: number;
  style?: string;
  quality?: string;
  duration?: number;
  resolution?: string;
  audio?: boolean;
  camera?: string;
  refImages?: string[]; // data URLs or http urls (image mode references / video start frame)
  endImage?: string;
  steps?: number;
  guidance?: number;
  [k: string]: unknown;
};

export function dimsFor(aspect = "1:1", base = 1024) {
  const [a, b] = aspect.split(":").map(Number);
  if (!a || !b) return { width: base, height: base };
  const r = a / b;
  let w = r >= 1 ? base : Math.round(base * r);
  let h = r >= 1 ? Math.round(base / r) : base;
  w = Math.max(256, Math.round(w / 64) * 64);
  h = Math.max(256, Math.round(h / 64) * 64);
  return { width: w, height: h };
}

type Out = { data: Buffer; mime: string };
type Progress = (pct: number) => void;

const dataUrlToBuf = (u: string) => {
  const m = u.match(/^data:([^;]+);base64,([\s\S]*)$/);
  if (!m) return null;
  return { mime: m[1], buf: Buffer.from(m[2], "base64") };
};

async function fetchBuf(url: string, headers?: Record<string, string>, timeoutMs = 300000): Promise<Out> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers, signal: ac.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching result: ${(await r.text()).slice(0, 300)}`);
    return { data: Buffer.from(await r.arrayBuffer()), mime: r.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream" };
  } finally {
    clearTimeout(t);
  }
}

async function jsonReq(url: string, init: RequestInit, timeoutMs = 120000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ac.signal });
    const text = await r.text();
    let j: any = null;
    try {
      j = JSON.parse(text);
    } catch { /* */ }
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${String(j?.error?.message ?? j?.detail ?? j?.error ?? j?.message ?? text).slice(0, 400)}`);
    return j;
  } finally {
    clearTimeout(t);
  }
}

const getPath = (o: any, p: string) => p.split(".").filter(Boolean).reduce((a, k) => (a == null ? a : a[/^\d+$/.test(k) ? Number(k) : k]), o);

function findUrl(j: any, kind: Kind): string | null {
  const cands = [j?.video?.url, j?.videos?.[0]?.url, j?.images?.[0]?.url, j?.image?.url, j?.output, j?.output?.[0], j?.data?.[0]?.url, j?.url, j?.result?.url, j?.video_url, j?.output?.video, j?.output?.url];
  for (const c of cands) if (typeof c === "string" && /^https?:|^data:/.test(c)) return c;
  void kind;
  return null;
}

async function resolveOutput(urlOrData: string, headers?: Record<string, string>): Promise<Out> {
  const d = dataUrlToBuf(urlOrData);
  if (d) return { data: d.buf, mime: d.mime };
  return fetchBuf(urlOrData, headers);
}

/* ---------------- image adapters ---------------- */

async function imgPollinations(p: Provider, model: string, a: MediaParams): Promise<Out> {
  const { width, height } = a.width && a.height ? { width: a.width, height: a.height } : dimsFor(a.aspect);
  const base = p.imagePath?.startsWith("http") ? p.imagePath : "https://image.pollinations.ai/prompt/";
  const prompt = [a.prompt, a.style ? `, ${a.style} style` : ""].join("");
  const q = new URLSearchParams({ model, width: String(width), height: String(height), nologo: "true", private: "true", enhance: "false" });
  if (a.seed != null) q.set("seed", String(a.seed));
  if (a.negative) q.set("negative_prompt", a.negative);
  const hdr: Record<string, string> = {};
  if (p.apiKey) hdr.Authorization = `Bearer ${p.apiKey}`;
  const o = await fetchBuf(`${base.replace(/\/$/, "")}/${encodeURIComponent(prompt)}?${q}`, hdr, 240000);
  if (!o.mime.startsWith("image/")) throw new Error(`Unexpected response type ${o.mime}`);
  return o;
}

function openaiSize(model: string, a: MediaParams) {
  const m = model.toLowerCase();
  const r = (() => {
    const [x, y] = (a.aspect ?? "1:1").split(":").map(Number);
    return x / y;
  })();
  if (m.includes("gpt-image")) return r > 1.2 ? "1536x1024" : r < 0.83 ? "1024x1536" : "1024x1024";
  if (m.includes("dall-e-3")) return r > 1.2 ? "1792x1024" : r < 0.83 ? "1024x1792" : "1024x1024";
  if (m.includes("dall-e-2")) return "1024x1024";
  const { width, height } = a.width && a.height ? { width: a.width, height: a.height } : dimsFor(a.aspect);
  return `${width}x${height}`;
}

async function imgOpenAI(p: Provider, model: string, a: MediaParams): Promise<Out> {
  const url = providerUrl(p, p.imagePath || "/images/generations");
  const prompt = a.style ? `${a.prompt}\nStyle: ${a.style}` : a.prompt;
  const refs = (a.refImages ?? []).map(dataUrlToBuf).filter(Boolean) as { mime: string; buf: Buffer }[];
  let j: any;
  if (refs.length && /gpt-image|dall-e-2/.test(model)) {
    const fd = new FormData();
    fd.set("model", model);
    fd.set("prompt", prompt);
    refs.forEach((r, i) => fd.append(refs.length > 1 ? "image[]" : "image", new Blob([new Uint8Array(r.buf)], { type: r.mime }), `ref${i}.${r.mime.split("/")[1] ?? "png"}`));
    const h = authHeaders(p);
    delete h["content-type"];
    j = await jsonReq(url.replace(/\/generations$/, "/edits"), { method: "POST", headers: h, body: fd }, 600000);
  } else {
    const body: Record<string, unknown> = { model, prompt, n: 1, size: openaiSize(model, a) };
    if (!/gpt-image/.test(model)) body.response_format = "b64_json";
    if (a.quality && /gpt-image|dall-e-3/.test(model)) body.quality = a.quality;
    if (a.seed != null && !/gpt-image|dall-e/.test(model)) body.seed = a.seed;
    if (a.negative && !/gpt-image|dall-e/.test(model)) body.negative_prompt = a.negative;
    if (a.steps && !/gpt-image|dall-e/.test(model)) body.steps = a.steps;
    j = await jsonReq(url, { method: "POST", headers: authHeaders(p), body: JSON.stringify(body) }, 600000);
  }
  const d = j?.data?.[0] ?? j?.images?.[0];
  if (d?.b64_json) return { data: Buffer.from(d.b64_json, "base64"), mime: "image/png" };
  if (d?.url) return fetchBuf(d.url);
  throw new Error("Provider response had no image data.");
}

/* ---------------- Google Gemini (native image model) ---------------- */

/**
 * Gemini's image models (`gemini-2.5-flash-image`, `gemini-3-pro-image`) are not exposed
 * through an OpenAI-compatible `images/generations` route – they are reached with
 * `generateContent` and a response modality of `IMAGE`. The binary arrives inline as base64.
 */
async function imgGemini(p: Provider, model: string, a: MediaParams): Promise<Out> {
  const tpl = p.imagePath || "/models/{{model}}:generateContent";
  const path = tpl.replace("{{model}}", encodeURIComponent(model));
  const url = providerUrl(p, path);
  const parts: Record<string, unknown>[] = [{ text: a.prompt }];
  for (const r of a.refImages ?? []) {
    const m = r.match(/^data:([^;]+);base64,(.*)$/s);
    if (m) parts.push({ inline_data: { mime_type: m[1], data: m[2] } });
  }
  const body = {
    contents: [{ role: "user", parts }],
    generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
  };
  const j = await jsonReq(url, { method: "POST", headers: authHeaders(p), body: JSON.stringify(body) }, 600000);
  const cands = j?.candidates ?? [];
  for (const c of cands) {
    const inline = (c?.content?.parts ?? []).find((x: any) => x?.inlineData?.data || x?.inline_data?.data);
    const data = inline?.inlineData?.data ?? inline?.inline_data?.data;
    const mime = inline?.inlineData?.mimeType ?? inline?.inline_data?.mime_type ?? "image/png";
    if (data) return { data: Buffer.from(data, "base64"), mime };
  }
  throw new Error("Gemini returned no inline image data.");
}

/* ---------------- Cloudflare Workers AI ---------------- */

/**
 * Cloudflare Workers AI runs a model through `POST /run/{model}` and answers with a
 * base64 payload in `result.image` (or `result` directly for some models).
 */
async function imgCloudflare(p: Provider, model: string, a: MediaParams): Promise<Out> {
  const tpl = p.imagePath || "/run/{{model}}";
  const url = providerUrl(p, tpl.replace("{{model}}", encodeURIComponent(model)));
  const { width, height } = a.width && a.height ? { width: a.width, height: a.height } : dimsFor(a.aspect);
  const body: Record<string, unknown> = { prompt: a.prompt, num_steps: a.steps ?? 4, width, height };
  if (a.seed != null) body.seed = a.seed;
  if (a.negative) body.negative_prompt = a.negative;
  const j = await jsonReq(url, { method: "POST", headers: authHeaders(p), body: JSON.stringify(body) }, 600000);
  const r = j?.result ?? j;
  const b64 = typeof r === "string" ? r : r?.image ?? r?.images?.[0] ?? r?.b64_json;
  if (typeof b64 === "string" && b64) return { data: Buffer.from(b64, "base64"), mime: "image/png" };
  const u = typeof r === "object" ? r?.url : undefined;
  if (typeof u === "string") return resolveOutput(u);
  throw new Error("Cloudflare Workers AI returned no image data.");
}

/* ---------------- fal ---------------- */

async function falRun(p: Provider, model: string, input: Record<string, unknown>, kind: Kind, progress: Progress): Promise<Out> {
  const base = p.baseUrl.replace(/\/$/, "");
  const sub = await jsonReq(`${base}/${model}`, { method: "POST", headers: authHeaders(p), body: JSON.stringify(input) });
  const statusUrl = sub.status_url ?? `${base}/${model}/requests/${sub.request_id}/status`;
  const resultUrl = sub.response_url ?? `${base}/${model}/requests/${sub.request_id}`;
  const t0 = Date.now();
  for (;;) {
    await sleep(3000);
    const s = await jsonReq(statusUrl, { headers: authHeaders(p) });
    if (s.status === "COMPLETED") break;
    if (s.status === "FAILED" || s.error) throw new Error(`fal job failed: ${JSON.stringify(s.error ?? s).slice(0, 300)}`);
    progress(Math.min(90, 10 + Math.round((Date.now() - t0) / 3000)));
    if (Date.now() - t0 > 30 * 60_000) throw new Error("fal job timed out after 30 minutes.");
  }
  const r = await jsonReq(resultUrl, { headers: authHeaders(p) });
  const u = findUrl(r, kind);
  if (!u) throw new Error("fal result had no media URL.");
  return resolveOutput(u);
}

/* ---------------- replicate ---------------- */

async function replicateRun(p: Provider, model: string, input: Record<string, unknown>, progress: Progress): Promise<Out> {
  const base = p.baseUrl.replace(/\/$/, "");
  const url = model.includes(":") ? `${base}/predictions` : `${base}/models/${model}/predictions`;
  const body = model.includes(":") ? { version: model.split(":")[1], input } : { input };
  let pr = await jsonReq(url, { method: "POST", headers: { ...authHeaders(p), Prefer: "wait=30" }, body: JSON.stringify(body) });
  const t0 = Date.now();
  while (pr.status === "starting" || pr.status === "processing") {
    await sleep(3000);
    pr = await jsonReq(pr.urls.get, { headers: authHeaders(p) });
    progress(Math.min(90, 10 + Math.round((Date.now() - t0) / 3000)));
    if (Date.now() - t0 > 30 * 60_000) throw new Error("Replicate prediction timed out.");
  }
  if (pr.status !== "succeeded") throw new Error(`Replicate ${pr.status}: ${String(pr.error ?? "").slice(0, 300)}`);
  const u = Array.isArray(pr.output) ? pr.output[0] : pr.output;
  if (typeof u !== "string") throw new Error("Replicate returned no output URL.");
  return resolveOutput(u, { Authorization: `Bearer ${p.apiKey}` });
}

/* ---------------- generic (template driven) ---------------- */

function fill(tpl: string, vars: Record<string, unknown>) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    const v = vars[k];
    if (v == null) return "";
    return typeof v === "string" ? JSON.stringify(v).slice(1, -1) : String(v);
  });
}

async function genericRun(p: Provider, kind: Kind, model: string, a: MediaParams, progress: Progress): Promise<Out> {
  const c = p.adapterConfig ?? {};
  const vars = { model, prompt: a.prompt, negative: a.negative ?? "", aspect: a.aspect ?? "", duration: a.duration ?? "", seed: a.seed ?? "", image: a.refImages?.[0] ?? "", endImage: a.endImage ?? "", resolution: a.resolution ?? "", width: a.width ?? dimsFor(a.aspect).width, height: a.height ?? dimsFor(a.aspect).height };
  const submit = providerUrl(p, c.submitPath || (kind === "image" ? p.imagePath : p.videoPath));
  const bodyStr = c.bodyTemplate ? fill(c.bodyTemplate, vars) : JSON.stringify({ model, prompt: a.prompt });
  const j = await jsonReq(submit, { method: c.method || "POST", headers: authHeaders(p), body: bodyStr }, 600000);
  let result = c.resultPath ? getPath(j, c.resultPath) : findUrl(j, kind);
  if (typeof result === "string" && /^(https?:|data:)/.test(result)) return resolveOutput(result);
  if (j?.data?.[0]?.b64_json) return { data: Buffer.from(j.data[0].b64_json, "base64"), mime: kind === "image" ? "image/png" : "video/mp4" };
  const id = c.idPath ? getPath(j, c.idPath) : j?.id ?? j?.request_id ?? j?.task_id;
  if (!id || !c.statusPath) throw new Error("Generic adapter: no media URL in response and no job id/status path configured.");
  const t0 = Date.now();
  const done = (c.doneValues || "completed,succeeded,success,done").toLowerCase().split(",").map((x) => x.trim());
  const fail = (c.failValues || "failed,error,cancelled").toLowerCase().split(",").map((x) => x.trim());
  for (;;) {
    await sleep(Math.max(1, Number(c.pollSec) || 4) * 1000);
    const sj = await jsonReq(providerUrl(p, fill(c.statusPath, { ...vars, id: String(id) })), { headers: authHeaders(p) });
    const st = String(getPath(sj, c.statusField || "status") ?? "").toLowerCase();
    if (fail.includes(st)) throw new Error(`Job ${st}: ${JSON.stringify(sj).slice(0, 300)}`);
    if (done.includes(st)) {
      result = c.resultPath ? getPath(sj, c.resultPath) : findUrl(sj, kind);
      if (typeof result === "string") return resolveOutput(result);
      if (c.contentPath) return fetchBuf(providerUrl(p, fill(c.contentPath, { ...vars, id: String(id) })), authHeaders(p));
      throw new Error("Job finished but no result URL found (set resultPath).");
    }
    progress(Math.min(90, 10 + Math.round((Date.now() - t0) / 4000)));
    if (Date.now() - t0 > 30 * 60_000) throw new Error("Job timed out after 30 minutes.");
  }
}

/* ---------------- video adapters ---------------- */

async function vidOpenAI(p: Provider, model: string, a: MediaParams, progress: Progress): Promise<Out> {
  const base = p.baseUrl.replace(/\/$/, "");
  const create = providerUrl(p, p.videoPath || "/videos");
  const portrait = (a.aspect ?? "16:9").split(":").map(Number).reduce((x, y) => x / y) < 1;
  const hi = /pro/.test(model) && a.resolution === "1080p";
  const size = portrait ? (hi ? "1024x1792" : "720x1280") : hi ? "1792x1024" : "1280x720";
  const sec = [4, 8, 12].reduce((best, s) => (Math.abs(s - (a.duration ?? 8)) < Math.abs(best - (a.duration ?? 8)) ? s : best), 8);
  const fd = new FormData();
  fd.set("model", model);
  fd.set("prompt", a.prompt);
  fd.set("size", size);
  fd.set("seconds", String(sec));
  const ref = a.refImages?.[0] ? dataUrlToBuf(a.refImages[0]) : null;
  if (ref) fd.set("input_reference", new Blob([new Uint8Array(ref.buf)], { type: ref.mime }), `start.${ref.mime.split("/")[1] ?? "png"}`);
  const h = authHeaders(p);
  delete h["content-type"];
  let job = await jsonReq(create, { method: "POST", headers: h, body: fd }, 300000);
  const t0 = Date.now();
  while (job.status === "queued" || job.status === "in_progress") {
    await sleep(4000);
    job = await jsonReq(`${base}/videos/${job.id}`, { headers: authHeaders(p) });
    progress(typeof job.progress === "number" ? Math.min(95, job.progress) : Math.min(90, 10 + Math.round((Date.now() - t0) / 4000)));
    if (Date.now() - t0 > 30 * 60_000) throw new Error("Video job timed out.");
  }
  if (job.status !== "completed") throw new Error(`Video ${job.status}: ${JSON.stringify(job.error ?? job).slice(0, 300)}`);
  const o = await fetchBuf(`${base}/videos/${job.id}/content`, { Authorization: `Bearer ${p.apiKey}` });
  return { data: o.data, mime: o.mime.startsWith("video/") ? o.mime : "video/mp4" };
}

async function vidPollinations(p: Provider, model: string, a: MediaParams, progress: Progress): Promise<Out> {
  const base = p.videoPath?.startsWith("http") ? p.videoPath : "https://image.pollinations.ai/prompt/";
  const q = new URLSearchParams({ model, nologo: "true" });
  if (a.duration) q.set("duration", String(a.duration));
  if (a.aspect) q.set("aspectRatio", a.aspect);
  if (a.seed != null) q.set("seed", String(a.seed));
  const hdr: Record<string, string> = {};
  if (p.apiKey) hdr.Authorization = `Bearer ${p.apiKey}`;
  progress(15);
  const o = await fetchBuf(`${base.replace(/\/$/, "")}/${encodeURIComponent(a.prompt)}?${q}`, hdr, 900000);
  if (!o.mime.startsWith("video/")) throw new Error(`Provider returned ${o.mime} instead of a video (this model may require an API key / higher tier).`);
  return o;
}

function falInput(kind: Kind, model: string, a: MediaParams): Record<string, unknown> {
  const { width, height } = a.width && a.height ? { width: a.width, height: a.height } : dimsFor(a.aspect);
  const inp: Record<string, unknown> = { prompt: a.camera ? `${a.prompt}. Camera: ${a.camera}` : a.prompt };
  if (a.negative) inp.negative_prompt = a.negative;
  if (a.seed != null) inp.seed = a.seed;
  if (kind === "image") {
    inp.image_size = { width, height };
    inp.num_images = 1;
    if (a.steps) inp.num_inference_steps = a.steps;
    if (a.guidance) inp.guidance_scale = a.guidance;
    if (a.refImages?.[0]) inp.image_url = a.refImages[0];
  } else {
    if (a.aspect) inp.aspect_ratio = a.aspect;
    if (a.duration) inp.duration = /veo/.test(model) ? `${a.duration}s` : String(a.duration);
    if (a.resolution) inp.resolution = a.resolution;
    if (a.audio != null && /veo/.test(model)) inp.generate_audio = a.audio;
    if (a.refImages?.[0]) inp.image_url = a.refImages[0];
    if (a.endImage) inp.tail_image_url = a.endImage;
  }
  return inp;
}

function replicateInput(kind: Kind, model: string, a: MediaParams): Record<string, unknown> {
  const inp: Record<string, unknown> = { prompt: a.camera ? `${a.prompt}. Camera: ${a.camera}` : a.prompt };
  if (a.aspect) inp.aspect_ratio = a.aspect;
  if (a.seed != null) inp.seed = a.seed;
  if (a.negative) inp.negative_prompt = a.negative;
  if (kind === "video") {
    if (a.duration) inp.duration = a.duration;
    if (a.resolution) inp.resolution = a.resolution;
    if (a.refImages?.[0]) inp[/minimax/.test(model) ? "first_frame_image" : /kling/.test(model) ? "start_image" : "image"] = a.refImages[0];
    if (a.endImage && /kling/.test(model)) inp.end_image = a.endImage;
  } else if (a.refImages?.[0]) inp.image = a.refImages[0];
  return inp;
}

async function runTarget(kind: Kind, t: Target, a: MediaParams, progress: Progress): Promise<Out> {
  const p = t.provider;
  const adapter = kind === "image" ? p.imageAdapter : p.videoAdapter;
  switch (adapter) {
    case "pollinations":
      return kind === "image" ? imgPollinations(p, t.modelId, a) : vidPollinations(p, t.modelId, a, progress);
    case "openai":
      return kind === "image" ? imgOpenAI(p, t.modelId, a) : vidOpenAI(p, t.modelId, a, progress);
    case "gemini":
      return imgGemini(p, t.modelId, a);
    case "cloudflare":
      return imgCloudflare(p, t.modelId, a);
    case "fal":
      return falRun(p, t.modelId, falInput(kind, t.modelId, a), kind, progress);
    case "replicate":
      return replicateRun(p, t.modelId, replicateInput(kind, t.modelId, a), progress);
    case "generic":
      return genericRun(p, kind, t.modelId, a, progress);
    default:
      throw new Error(`${p.name} has no ${kind} adapter configured. Edit the provider and choose an adapter.`);
  }
}

/* ---------------- jobs ---------------- */

const extFor = (mime: string, kind: Kind) => {
  if (mime.includes("png")) return "png";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("mp4")) return "mp4";
  return kind === "image" ? "png" : "mp4";
};

const g = globalThis as unknown as { __aethJobs?: Map<string, Promise<void>> };
const jobs = (g.__aethJobs ??= new Map());

/**
 * Start one or more generation jobs.
 *
 * When a collection is given the finished file is also copied into that collection in the
 * workspace, so generated media ends up next to the project it belongs to.
 */
export async function createMediaJobs(kind: Kind, requestedModel: string, params: MediaParams, count = 1, parentId = "", collection = "") {
  const ids: string[] = [];
  for (let i = 0; i < Math.max(1, Math.min(count, 8)); i++) {
    const id = crypto.randomUUID();
    const p = { ...params };
    if (i > 0 && p.seed != null) p.seed = Number(p.seed) + i;
    const stored = { ...p, refImages: (p.refImages ?? []).map((r) => (r.startsWith("data:") ? "[attached]" : r)), endImage: p.endImage ? "[attached]" : undefined };
    await db.insert(mediaItems).values({ id, kind, status: "pending", prompt: params.prompt, requestedModel, params: stored, parentId });
    ids.push(id);
    jobs.set(id, runJob(id, kind, requestedModel, p, collection).finally(() => jobs.delete(id)));
  }
  return ids;
}

async function runJob(id: string, kind: Kind, requested: string, params: MediaParams, collection = "") {
  const started = Date.now();
  const upd = (v: Partial<typeof mediaItems.$inferInsert>) => db.update(mediaItems).set(v).where(eq(mediaItems.id, id));
  const progress = (n: number) => void upd({ progress: n }).catch(() => {});
  await upd({ status: "running", progress: 5 });
  try {
    const plan = await resolvePlan(requested, kind);
    if (plan.error || !plan.targets.length) throw new Error(plan.error ?? `No ${kind} models available.`);
    const errs: string[] = [];
    for (const t of plan.targets) {
      const p = t.provider;
      if (p.requiresKey && !p.apiKey) {
        errs.push(`${p.name}: API key missing`);
        await addLog("warn", `studio`, `Skipped ${p.name}: API key is not set.`);
        continue;
      }
      try {
        const out = await runTarget(kind, t, params, progress);
        const ext = extFor(out.mime, kind);
        const file = `${id}.${ext}`;
        await writeMedia(file, out.data);
        if (collection) {
          // Keep a copy in the workspace collection so the asset belongs to a project.
          try {
            const { getProject, projectKey } = await import("./projects");
            const col = await getProject(collection);
            if (col) {
              const store = getStore();
              const root = projectKey(col.id, "media");
              const safeName = `${String(params.prompt ?? "asset").slice(0, 40).replace(/[^\w\s-]+/g, "").trim().replace(/\s+/g, "-") || "asset"}.${ext}`;
              await store.write(root, safeName, out.data);
              await store.write(root, `${safeName}.prompt.txt`, `${params.prompt}

model: ${t.modelId}
provider: ${p.name}
`);
            }
          } catch {
            /* the copy is a convenience – the asset itself is already saved */
          }
        }
        await upd({ status: "done", progress: 100, file, mime: out.mime, model: t.modelId, provider: p.name, finishedAt: new Date() });
        await recordRequest({ endpoint: `studio/${kind}`, requestedModel: requested, provider: p.name, model: t.modelId, ok: true, latencyMs: Date.now() - started });
        return;
      } catch (e) {
        const msg = (e as Error).message;
        const f = classify(t, undefined, "", /HTTP \d+/.test(msg) ? undefined : e);
        const reason = /HTTP \d+/.test(msg) ? msg : f.reason;
        errs.push(`${p.name}/${t.modelId}: ${reason}`);
        await addLog("error", "studio", `${kind} generation failed on ${p.name} · ${t.modelId}: ${reason}`, { requested, provider: p.id, model: t.modelId });
        if (plan.stopAfterFirst || p.singleAttempt || t.row?.singleAttempt) break;
      }
    }
    throw new Error(errs.join(" | ") || "All providers failed.");
  } catch (e) {
    const msg = (e as Error).message;
    await upd({ status: "error", error: msg, finishedAt: new Date() });
    await recordRequest({ endpoint: `studio/${kind}`, requestedModel: requested, ok: false, error: msg, latencyMs: Date.now() - started });
    await addLog("error", "studio", `Generation failed: ${msg}`, { kind, prompt: params.prompt.slice(0, 200) });
  }
}

export async function awaitJob(id: string, timeoutMs = 35 * 60_000) {
  const t0 = Date.now();
  await jobs.get(id);
  for (;;) {
    const [row] = await db.select().from(mediaItems).where(eq(mediaItems.id, id));
    if (!row) throw new Error("Job vanished.");
    if (row.status === "done" || row.status === "error") return row;
    if (Date.now() - t0 > timeoutMs) throw new Error("Timed out waiting for media job.");
    await sleep(1000);
  }
}

export { joinUrl };

export async function testMediaTarget(t: Target, kind: Kind): Promise<{ ok: boolean; note?: string; ms?: number }> {
  const adapter = kind === "image" ? t.provider.imageAdapter : t.provider.videoAdapter;
  if (!adapter || adapter === "none") return { ok: false, note: `No ${kind} adapter set on ${t.provider.name}. Edit the provider to choose one.` };
  if (kind === "video") return { ok: true, note: `Configuration OK (${adapter} adapter). Video generation is not auto-run to avoid cost – use Media Studio.` };
  const s = Date.now();
  try {
    const out = await runTarget("image", t, { prompt: "a small red circle on a white background", aspect: "1:1", width: 256, height: 256 }, () => {});
    return { ok: true, note: `Generated ${out.mime} (${Math.round(out.data.length / 1024)} KB)`, ms: Date.now() - s };
  } catch (e) {
    return { ok: false, note: (e as Error).message.slice(0, 300), ms: Date.now() - s };
  }
}
