import { authGateway, oaiError } from "@/lib/auth";
import { createMediaJobs, awaitJob, readMedia } from "@/lib/media";
import { ensureSeed } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  await ensureSeed();
  const a = await authGateway(req);
  if (!a.ok) return a.response;
  const b = await req.json().catch(() => null);
  if (!b?.prompt) return oaiError(400, "'prompt' is required.");
  const size = String(b.size ?? "1024x1024").match(/(\d+)x(\d+)/);
  const w = size ? Number(size[1]) : 1024;
  const h = size ? Number(size[2]) : 1024;
  const ids = await createMediaJobs("image", String(b.model ?? "auto"), { prompt: String(b.prompt), width: w, height: h, aspect: `${w}:${h}`, quality: b.quality, seed: b.seed }, Math.min(Number(b.n) || 1, 4));
  const rows = await Promise.all(ids.map((id) => awaitJob(id)));
  const ok = rows.filter((r) => r.status === "done");
  if (!ok.length) return oaiError(502, rows[0]?.error || "Image generation failed.", "upstream_error");
  const origin = new URL(req.url).origin;
  const data = await Promise.all(
    ok.map(async (r) => (b.response_format === "url" ? { url: `${origin}/api/media/file/${r.file}`, model: r.model } : { b64_json: ((await readMedia(r.file)) ?? Buffer.alloc(0)).toString("base64"), model: r.model })),
  );
  return Response.json({ created: Math.floor(Date.now() / 1000), data });
}
