import { eq } from "drizzle-orm";
import { db } from "@/db";
import { turnJobs } from "@/db/schema";
import { watchJob } from "@/lib/jobs";
import { bad } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Watches a job as an NDJSON stream of its events, in order.
 *
 * Any browser can connect at any point: ?after=<seq> resumes from the last event it has seen, so a
 * refresh or a dropped connection never loses the answer. The stream also restarts a job whose
 * runner has died, because a serverless hand-off can be lost.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const token = req.headers.get("x-job-token") ?? "";
  const startAfter = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
  const [job] = await db.select({ token: turnJobs.token }).from(turnJobs).where(eq(turnJobs.id, id));
  if (!job) return bad("Job not found.", 404);
  if (job.token !== token) return bad("Forbidden.", 403);

  const enc = new TextEncoder();
  let closed = false;
  req.signal.addEventListener("abort", () => (closed = true));

  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (ev: Record<string, unknown>) => {
        try {
          ctrl.enqueue(enc.encode(JSON.stringify(ev) + "\n"));
        } catch {
          closed = true;
        }
      };
      try {
        await watchJob({
          jobId: id,
          token,
          origin: url.origin,
          after: startAfter,
          isClosed: () => closed,
          onEvent: send,
        });
      } catch {
        /* the database or the connection failed – the client reconnects with its cursor */
      } finally {
        try {
          ctrl.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
  });
}
