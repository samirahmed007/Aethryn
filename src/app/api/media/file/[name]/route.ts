import { readMedia } from "@/lib/media";
import { mimeFor } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  const bytes = await readMedia(name);
  if (!bytes) return new Response("Not found", { status: 404 });
  const size = bytes.length;
  const type = mimeFor(name);
  const range = req.headers.get("range");
  const dl = new URL(req.url).searchParams.get("download");
  const base: Record<string, string> = { "content-type": type, "accept-ranges": "bytes", "cache-control": "private, max-age=3600" };
  if (dl) base["content-disposition"] = `attachment; filename="${dl.replace(/[^\w.\- ]/g, "_")}"`;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    const start = m?.[1] ? Number(m[1]) : 0;
    const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const part = new Uint8Array(bytes.subarray(start, end + 1));
    return new Response(part, { status: 206, headers: { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(part.length) } });
  }
  return new Response(new Uint8Array(bytes), { headers: { ...base, "content-length": String(size) } });
}
