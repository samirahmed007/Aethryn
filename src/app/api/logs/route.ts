import { db } from "@/db";
import { logs } from "@/db/schema";
import { desc, gt } from "drizzle-orm";
import { json, wrap } from "@/lib/api";
import { addLog, type LogLevel } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = wrap(async (req) => {
  const since = Number(new URL(req.url).searchParams.get("since") ?? 0);
  const rows = since
    ? await db.select().from(logs).where(gt(logs.id, since)).orderBy(logs.id).limit(500)
    : (await db.select().from(logs).orderBy(desc(logs.id)).limit(300)).reverse();
  return json(rows);
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  await addLog((b.level as LogLevel) ?? "error", b.source ?? "client", String(b.message ?? ""), b.detail ?? null);
  return json({ ok: true });
});

export const DELETE = wrap(async () => {
  await db.delete(logs);
  return json({ ok: true });
});
