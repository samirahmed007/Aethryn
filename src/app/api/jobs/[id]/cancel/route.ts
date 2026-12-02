import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { turnJobs } from "@/db/schema";
import { bad, json, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";

/** Stops a job. The running segment sees the flag on its next heartbeat and saves what it has. */
export const POST = wrap<{ id: string }>(async (req, { id }) => {
  const token = req.headers.get("x-job-token") ?? "";
  const stopped = await db
    .update(turnJobs)
    .set({ status: "cancelled", leaseUntil: null, updatedAt: new Date() })
    .where(and(eq(turnJobs.id, id), eq(turnJobs.token, token), or(eq(turnJobs.status, "queued"), eq(turnJobs.status, "running"))))
    .returning({ id: turnJobs.id });
  if (!stopped.length) {
    const [job] = await db.select({ token: turnJobs.token }).from(turnJobs).where(eq(turnJobs.id, id));
    if (!job || job.token !== token) return bad("Job not found.", 404);
  }
  return json({ ok: true });
});
