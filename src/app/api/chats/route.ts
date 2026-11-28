import { db } from "@/db";
import { chats, messages } from "@/db/schema";
import { desc, ilike, or, inArray, sql } from "drizzle-orm";
import { json, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = wrap(async (req) => {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  if (!q) return json(await db.select().from(chats).orderBy(desc(chats.pinned), desc(chats.updatedAt)).limit(1000));
  const like = `%${q.replace(/[%_]/g, "\\$&")}%`;
  const hit = await db.selectDistinct({ id: messages.chatId }).from(messages).where(ilike(messages.content, like)).limit(200);
  const ids = hit.map((h) => h.id);
  const rows = await db
    .select()
    .from(chats)
    .where(ids.length ? or(ilike(chats.title, like), inArray(chats.id, ids)) : ilike(chats.title, like))
    .orderBy(desc(chats.updatedAt))
    .limit(200);
  return json(rows);
});

export const POST = wrap(async (req) => {
  const b = await req.json().catch(() => ({}));
  const id = b.id ?? crypto.randomUUID();
  const [row] = await db.insert(chats).values({ id, title: b.title ?? "New chat", model: b.model ?? "" }).onConflictDoNothing().returning();
  void sql;
  return json(row ?? { id });
});
