import type { ChatReq } from "@/lib/engine";
import { ensureSeed } from "@/lib/store";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { turnJobs } from "@/db/schema";
import { createJob, saveQuestion, triggerRun } from "@/lib/jobs";
import { bad, json } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The turn that is still running for a conversation.
 *
 * A browser that was closed while the turn was running asks for it here, so it can pick the
 * turn up again and show the answer as it is written.
 */
export async function GET(req: Request) {
  await ensureSeed();
  const chatId = new URL(req.url).searchParams.get("chatId") ?? "";
  if (!chatId) return bad("A chatId is required.");
  const [job] = await db
    .select({ id: turnJobs.id, token: turnJobs.token, status: turnJobs.status, finish: turnJobs.finish })
    .from(turnJobs)
    .where(and(eq(turnJobs.chatId, chatId), inArray(turnJobs.status, ["queued", "running"])))
    .orderBy(desc(turnJobs.createdAt))
    .limit(1);
  if (!job) return json({ job: null });
  return json({ job });
}

/** Starts a chat turn as a server-side job. The browser then watches it through /events. */
export async function POST(req: Request) {
  await ensureSeed();
  const body = (await req.json()) as ChatReq;
  if (!Array.isArray(body.messages)) return bad("A chat request needs a messages array.");
  if (body.sessionId) {
    try {
      const { sessionRoot } = await import("@/lib/session-workspace");
      sessionRoot(body.sessionId);
    } catch {
      /* an invalid session id simply falls back to the shared workspace */
    }
  }
  const { id, token } = await createJob(body);
  // The question is stored right away, so the conversation is there even if the browser goes
  // away while the turn is still running.
  const question = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
  await saveQuestion(body.sessionId ?? "", id, question).catch(() => {});
  await triggerRun(new URL(req.url).origin, id, token);
  return json({ id, token }, 201);
}
