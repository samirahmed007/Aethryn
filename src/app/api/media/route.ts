import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { desc } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";
import { createMediaJobs, type MediaParams } from "@/lib/media";
import { getSettings } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = wrap(async (req) => {
  const kind = new URL(req.url).searchParams.get("kind");
  const rows = await db.select().from(mediaItems).orderBy(desc(mediaItems.createdAt)).limit(400);
  return json(kind ? rows.filter((r) => r.kind === kind) : rows);
});

export const POST = wrap(async (req) => {
  const b = (await req.json()) as { kind: "image" | "video"; model?: string; count?: number; parentId?: string; collection?: string; params: MediaParams };
  if (!b.params?.prompt?.trim()) return bad("A prompt is required.");
  const st = await getSettings();
  const model = b.model || (b.kind === "image" ? st.defaultImageModel : st.defaultVideoModel) || "auto";
  const ids = await createMediaJobs(b.kind, model, b.params, b.count ?? 1, b.parentId ?? "", String(b.collection ?? ""));
  return json({ ids });
});
