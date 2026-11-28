import { authGateway, oaiError } from "@/lib/auth";
import { createMediaJobs, awaitJob } from "@/lib/media";
import { ensureSeed } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 3600;

export async function POST(req: Request) {
  await ensureSeed();
  const a = await authGateway(req);
  if (!a.ok) return a.response;
  const b = await req.json().catch(() => null);
  if (!b?.prompt) return oaiError(400, "'prompt' is required.");
  const [id] = await createMediaJobs("video", String(b.model ?? "auto"), {
    prompt: String(b.prompt),
    aspect: b.aspect_ratio ?? "16:9",
    duration: b.duration ? Number(b.duration) : b.seconds ? Number(b.seconds) : undefined,
    refImages: b.image ? [String(b.image)] : undefined,
    resolution: b.resolution,
    seed: b.seed,
  });
  const row = await awaitJob(id);
  if (row.status !== "done") return oaiError(502, row.error || "Video generation failed.", "upstream_error");
  return Response.json({ created: Math.floor(Date.now() / 1000), data: [{ url: `${new URL(req.url).origin}/api/media/file/${row.file}`, model: row.model, provider: row.provider }] });
}
