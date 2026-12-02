import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { turnJobs } from "@/db/schema";
import { addLog } from "@/lib/store";
import { runSegment, triggerRun } from "@/lib/jobs";
import { bad, json, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Runs one segment of a job. The response goes back at once (202); the segment itself runs in
 * `after()`, so the invocation lives for the whole segment. A segment that stops early for its
 * time budget hands the job on to a fresh invocation.
 */
export const POST = wrap<{ id: string }>(async (req, { id }) => {
  const token = req.headers.get("x-job-token") ?? "";
  const [job] = await db.select({ id: turnJobs.id }).from(turnJobs).where(and(eq(turnJobs.id, id), eq(turnJobs.token, token)));
  if (!job) return bad("Job not found.", 404);
  const origin = new URL(req.url).origin;
  after(async () => {
    try {
      const result = await runSegment(id, token);
      if (result === "continue") await triggerRun(origin, id, token);
    } catch (e) {
      await addLog("error", "playground", `Turn job ${id.slice(0, 8)} segment failed: ${(e as Error).message}`).catch(() => {});
    }
  });
  return json({ ok: true }, 202);
});
