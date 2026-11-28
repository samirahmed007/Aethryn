import fs from "node:fs";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { eq } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";
import { mediaPath } from "@/lib/media";

export const dynamic = "force-dynamic";

export const GET = wrap<{ id: string }>(async (_r, { id }) => {
  const [row] = await db.select().from(mediaItems).where(eq(mediaItems.id, id));
  return row ? json(row) : bad("Not found.", 404);
});

export const PATCH = wrap<{ id: string }>(async (req, { id }) => {
  const b = await req.json();
  const [row] = await db.update(mediaItems).set({ favorite: !!b.favorite }).where(eq(mediaItems.id, id)).returning();
  return row ? json(row) : bad("Not found.", 404);
});

export const DELETE = wrap<{ id: string }>(async (_r, { id }) => {
  const [row] = await db.select().from(mediaItems).where(eq(mediaItems.id, id));
  if (row?.file) fs.rmSync(mediaPath(row.file), { force: true });
  await db.delete(mediaItems).where(eq(mediaItems.id, id));
  return json({ ok: true });
});
