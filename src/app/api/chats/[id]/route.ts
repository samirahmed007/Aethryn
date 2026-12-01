import { db } from "@/db";
import { chats, messages } from "@/db/schema";
import { eq, asc } from "drizzle-orm";
import { json, bad, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = wrap<{ id: string }>(async (_r, { id }) => {
  const [chat] = await db.select().from(chats).where(eq(chats.id, id));
  if (!chat) return bad("Chat not found.", 404);
  const rows = await db.select().from(messages).where(eq(messages.chatId, id)).orderBy(asc(messages.idx));
  return json({
    chat,
    // The stored id is scoped to the conversation, so two chats can never fight over the same
    // message id. The original id travels in the meta and is handed back to the client.
    messages: rows.map((m) => {
      const meta = (m.meta ?? {}) as Record<string, unknown>;
      const { __orig, ...rest } = meta;
      return { id: typeof __orig === "string" ? __orig : m.id, role: m.role, content: m.content, ...rest };
    }),
  });
});

type M = { id: string; role: string; content: string; [k: string]: unknown };

export const PUT = wrap<{ id: string }>(async (req, { id }) => {
  const b = await req.json();
  const set: Record<string, unknown> = { updatedAt: new Date() };
  for (const k of ["title", "pinned", "model", "epoch", "projectId"]) if (k in b) set[k] = b[k];
  await db
    .insert(chats)
    .values({ id, title: b.title ?? "New chat", model: b.model ?? "", epoch: b.epoch ?? 0, projectId: b.projectId ?? "" })
    .onConflictDoNothing();
  await db.update(chats).set(set).where(eq(chats.id, id));
  if (Array.isArray(b.messages)) {
    await db.transaction(async (tx) => {
      await tx.delete(messages).where(eq(messages.chatId, id));
      const list = b.messages as M[];
      for (let i = 0; i < list.length; i += 50) {
        await tx.insert(messages).values(
          list.slice(i, i + 50).map((m, j) => {
            const { id: mid, role, content, ...meta } = m;
            // The id is scoped to the conversation: the original id travels in the meta and is
            // handed back to the client, so nothing changes for the user.
            return { id: `${id}~${mid}`, chatId: id, idx: i + j, role, content: content ?? "", meta: { ...meta, __orig: mid } };
          }),
        );
      }
    });
  }
  return json({ ok: true });
});

export const DELETE = wrap<{ id: string }>(async (_r, { id }) => {
  await db.delete(messages).where(eq(messages.chatId, id));
  await db.delete(chats).where(eq(chats.id, id));
  return json({ ok: true });
});
