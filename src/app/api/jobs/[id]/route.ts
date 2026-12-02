import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { turnJobs } from "@/db/schema";
import { bad, json, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * The state of a job.
 *
 * A browser that was closed while a turn was running asks for this to find out whether the
 * turn is still going, and then watches it again from the start.
 */
export const GET = wrap<{ id: string }>(async (req, { id }) => {
  const token = req.headers.get("x-job-token") ?? "";
  const [job] = await db
    .select({
      id: turnJobs.id,
      chatId: turnJobs.chatId,
      status: turnJobs.status,
      finish: turnJobs.finish,
      segments: turnJobs.segments,
      seq: turnJobs.seq,
      req: turnJobs.req,
      createdAt: turnJobs.createdAt,
    })
    .from(turnJobs)
    .where(and(eq(turnJobs.id, id), eq(turnJobs.token, token)));
  if (!job) return bad("Job not found.", 404);
  const req0 = job.req as { messages?: { role: string; content: string }[] };
  const question = [...(req0.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
  return json({
    id: job.id,
    chatId: job.chatId,
    status: job.status,
    finish: job.finish,
    segments: job.segments,
    seq: job.seq,
    question,
    createdAt: job.createdAt,
  });
});
