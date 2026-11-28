import { db } from "@/db";
import { models, providers } from "@/db/schema";
import { json, bad, wrap } from "@/lib/api";
import { authHeaders, providerUrl } from "@/lib/router";
import { addLog } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Server-side speech-to-text (Whisper) with true language auto-detection.
export const POST = wrap(async (req) => {
  const form = await req.formData();
  const file = form.get("file");
  const language = String(form.get("language") ?? "");
  if (!(file instanceof Blob)) return bad("No audio file.");
  const ms = await db.select().from(models);
  const ps = new Map((await db.select().from(providers)).map((p) => [p.id, p]));
  const cands = ms.filter((m) => m.enabled && m.type === "audio" && /whisper|transcribe/i.test(m.modelId) && ps.get(m.providerId)?.enabled && (!ps.get(m.providerId)!.requiresKey || ps.get(m.providerId)!.apiKey));
  if (!cands.length) return bad("No enabled Whisper/transcription model with a key. Enable Groq (whisper-large-v3-turbo) or OpenAI (whisper-1) in Providers.", 404);
  const errs: string[] = [];
  for (const m of cands) {
    const p = ps.get(m.providerId)!;
    try {
      const fd = new FormData();
      fd.set("file", file, "audio.webm");
      fd.set("model", m.modelId);
      fd.set("response_format", "verbose_json");
      if (language && language !== "auto") fd.set("language", language.split("-")[0]);
      const h = authHeaders(p);
      delete h["content-type"];
      const r = await fetch(providerUrl(p, "/audio/transcriptions"), { method: "POST", headers: h, body: fd });
      const t = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 200)}`);
      const j = JSON.parse(t);
      return json({ text: j.text ?? "", language: j.language ?? "", provider: p.name, model: m.modelId });
    } catch (e) {
      errs.push(`${p.name}: ${(e as Error).message}`);
      await addLog("error", "voice", `Transcription failed on ${p.name}: ${(e as Error).message}`);
    }
  }
  return bad(errs.join(" | "), 502);
});
