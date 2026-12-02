import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { db, withDbRetry } from "@/db";
import { chats, messages, turnEvents, turnJobs } from "@/db/schema";
import { converse, CARRY_WINDOW, type ChatReq } from "./engine";
import { addLog } from "./store";

/**
 * Server-side chat turns.
 *
 * A turn used to live and die with the browser request that started it: a closed tab, a
 * platform timeout or a refresh killed the answer, and the user had to press Continue. Now a
 * turn is a job. The job runs in segments – one serverless invocation each. A segment that runs
 * out of time, steps or length hands the job on to the next segment, so the work carries on
 * without the user doing anything. Every event is stored, so any browser can watch the job from
 * the beginning, reconnect at any point, or pick up the finished answer later.
 */

/** A segment stops for these reasons and the job carries on in the next one. */
const CARRY_ON = new Set(["budget", "step_limit", "length"]);
/**
 * How many segments a job may run.
 *
 * There is no time limit on a task: it carries on in one segment after the other for as long
 * as it takes. This is only a net against a job that never makes progress – the stall guard
 * below catches that much sooner. At roughly a minute a segment, this is over a month of
 * continuous work.
 */
const MAX_SEGMENTS = 50_000;
/** A runner that stops refreshing its lease for this long is considered gone. */
export const LEASE_MS = 60_000;

export const TERMINAL = new Set(["done", "error", "cancelled"]);

type Ev = Record<string, unknown> & { t: string };

export async function createJob(req: ChatReq): Promise<{ id: string; token: string }> {
  const id = randomUUID();
  const token = randomBytes(24).toString("hex");
  await withDbRetry(() =>
    db.insert(turnJobs).values({
      id,
      chatId: req.sessionId ?? "",
      status: "queued",
      req: req as unknown as Record<string, unknown>,
      token,
      leaseUntil: null,
    }),
  );
  return { id, token };
}

/** The answer so far: every text delta the job has produced, across all its segments. */
export async function jobText(jobId: string): Promise<string> {
  const rows = await db
    .select({ ev: turnEvents.ev })
    .from(turnEvents)
    .where(and(eq(turnEvents.jobId, jobId), sql`${turnEvents.ev}->>'t' = 'text'`))
    .orderBy(asc(turnEvents.seq));
  return rows.map((r) => String((r.ev as Ev).d ?? "")).join("");
}

/**
 * Records the question in the chat.
 *
 * The turn runs on the server, so the browser can go away while it works. The question is
 * stored right away, so the conversation is there to pick the answer up in. Every turn gets
 * its own row, so a conversation that is used through the plain API keeps all of its
 * questions – the browser replaces the conversation with its own copy when it saves.
 */
export async function saveQuestion(chatId: string, jobId: string, question: string) {
  if (!chatId || !question.trim()) return;
  await withDbRetry(async () => {
    const [chat] = await db.select({ id: chats.id }).from(chats).where(eq(chats.id, chatId));
    if (!chat) {
      await db.insert(chats).values({ id: chatId, title: "New chat", model: "", epoch: 0, projectId: "" }).onConflictDoNothing();
    }
    const rows = await db.select().from(messages).where(eq(messages.chatId, chatId)).orderBy(asc(messages.idx));
    const id = `${chatId}~job-${jobId}-q`;
    if (rows.some((r) => r.id === id)) return;
    await db
      .insert(messages)
      .values({ id, chatId, idx: rows.length, role: "user", content: question, meta: { __orig: `job-${jobId}-q` } })
      .onConflictDoNothing();
  });
}

/** Records the final answer in the chat, so it is there even if nobody is watching. */
async function saveAnswer(chatId: string, jobId: string, model: string, finish: string, text: string, question?: string) {
  if (!chatId) return;
  await withDbRetry(async () => {
    const rows = await db.select().from(messages).where(eq(messages.chatId, chatId)).orderBy(asc(messages.idx));
    const id = `${chatId}~job-${jobId}`;
    const meta = { __orig: `job-${jobId}`, jobId, model, finish, streaming: false };
    const existing = rows.find((r) => r.id === id);
    if (existing) {
      await db.update(messages).set({ content: text, meta }).where(eq(messages.id, id));
      return;
    }
    // The conversation row may not exist yet – the browser normally creates it when it saves.
    // A job that outlives the browser still has to leave a readable answer behind.
    await db.insert(chats).values({ id: chatId, title: "New chat", model, epoch: 0, projectId: "" }).onConflictDoNothing();
    // The question is kept with the answer, so the conversation reads properly even when the
    // browser never got the chance to save it.
    const questionId = `${chatId}~job-${jobId}-q`;
    const hasQuestion = rows.some((r) => r.role === "user");
    if (question && !hasQuestion) {
      await db.insert(messages).values({ id: questionId, chatId, idx: rows.length, role: "user", content: question }).onConflictDoNothing();
      rows.push({ id: questionId, chatId, idx: rows.length, role: "user", content: question, meta: {} } as (typeof rows)[number]);
    }
    await db.insert(messages).values({ id, chatId, idx: rows.length, role: "assistant", content: text, meta }).onConflictDoNothing();
  });
}

/** Hands the job to a fresh invocation. The response is not awaited – the next segment owns the work. */
export async function triggerRun(origin: string, jobId: string, token: string) {
  await fetch(`${origin}/api/jobs/${jobId}/run`, { method: "POST", headers: { "x-job-token": token } }).catch(() => {});
}

export type SegmentResult = "continue" | "finished" | "busy";

/**
 * Runs one segment of a job.
 *
 * The lease makes sure only one runner works on a job at a time. The segment streams the engine
 * into the event table; the client sees the events as they are stored.
 */
export async function runSegment(jobId: string, token: string): Promise<SegmentResult> {
  const now = new Date();
  const [job] = await db
    .update(turnJobs)
    .set({ status: sql`case when ${turnJobs.status} = 'queued' then 'running' else ${turnJobs.status} end`, leaseUntil: new Date(Date.now() + LEASE_MS), updatedAt: now })
    .where(
      and(
        eq(turnJobs.id, jobId),
        eq(turnJobs.token, token),
        or(eq(turnJobs.status, "queued"), eq(turnJobs.status, "running")),
        or(isNull(turnJobs.leaseUntil), lt(turnJobs.leaseUntil, now)),
      ),
    )
    .returning();
  if (!job) return "busy";

  const base = job.req as unknown as ChatReq;
  const first = job.segments === 0;
  // A later segment carries on from the exact character the previous one stopped at.
  const partial = first ? "" : await jobText(jobId);
  // The answer so far is the job's own state, and it can be very long. It is never sent to
  // the model in full – only the tail of it is, so the context of a segment stays the same
  // size however long the task runs. The whole answer is what the job stores and saves.
  const tail = partial.slice(-CARRY_WINDOW);
  const request: ChatReq = {
    ...base,
    resume: first ? base.resume : true,
    // The whole answer, so the engine can drop a model that restarts from the top.
    priorText: partial,
    // The tail of the answer, as the context this segment continues from.
    carryText: tail,
    job: true,
  };

  const ac = new AbortController();
  let seq = job.seq;
  const pending: Ev[] = [];
  const push = (ev: Ev) => {
    const last = pending[pending.length - 1];
    // Text deltas are stored in runs, so a long answer is a few hundred rows, not thousands.
    if (ev.t === "text" && last?.t === "text") last.d = String(last.d ?? "") + String(ev.d ?? "");
    else pending.push({ ...ev });
  };
  const flush = async () => {
    if (!pending.length) return;
    const rows = pending.splice(0).map((ev) => ({ jobId, seq: ++seq, ev: ev as Record<string, unknown> }));
    // A dropped connection must not lose the text of a segment, so the write is tried again.
    // The rows carry their own sequence number, so writing one twice is harmless.
    await withDbRetry(async () => {
      await db.insert(turnEvents).values(rows).onConflictDoNothing();
      await db.update(turnJobs).set({ seq, leaseUntil: new Date(Date.now() + LEASE_MS), updatedAt: new Date() }).where(eq(turnJobs.id, jobId));
    });
  };
  // A heartbeat keeps the lease alive while the model is silent (for example while it thinks).
  const beat = setInterval(() => {
    db.update(turnJobs).set({ leaseUntil: new Date(Date.now() + LEASE_MS) }).where(eq(turnJobs.id, jobId)).catch(() => {});
    db.select({ status: turnJobs.status }).from(turnJobs).where(eq(turnJobs.id, jobId)).then(([s]) => {
      if (s?.status === "cancelled") ac.abort();
    }).catch(() => {});
  }, 5000);

  let doneEv: Ev | null = null;
  let errorMsg = "";
  let lastFlush = Date.now();
  // A notice that was already given for this job is not repeated. A long task runs through
  // many segments, and the same news every time would bury the answer in noise.
  const seenNotices = new Set<string>(
    (
      await db
        .select({ ev: turnEvents.ev })
        .from(turnEvents)
        .where(and(eq(turnEvents.jobId, jobId), sql`${turnEvents.ev}->>'t' = 'notice'`))
    ).map((r) => String((r.ev as Ev).message ?? "")),
  );
  try {
    for await (const raw of converse(request, ac.signal)) {
      const ev = raw as Ev;
      // The segment's own end is decided below. Only the final end reaches the client.
      if (ev.t === "done") {
        doneEv = ev;
        continue;
      }
      if (ev.t === "budget") continue;
      // The engine asks the user to press Continue when a turn stops early. A job carries on by
      // itself in those cases, so the notice is replaced by a progress event further down.
      if (ev.t === "notice" && typeof ev.message === "string" && /press Continue|Send "continue"|auto-continue limit/i.test(ev.message)) continue;
      if (ev.t === "notice" && typeof ev.message === "string") {
        if (seenNotices.has(ev.message)) continue;
        seenNotices.add(ev.message);
      }
      if (ev.t === "error") errorMsg = String(ev.message ?? "");
      push(ev);
      if (Date.now() - lastFlush > 250) {
        await flush();
        lastFlush = Date.now();
      }
    }
    if (!doneEv && !ac.signal.aborted) errorMsg ||= "The engine stopped without finishing.";
  } catch (e) {
    errorMsg = (e as Error).message;
    await addLog("error", "playground", `Turn job ${jobId.slice(0, 8)} crashed: ${errorMsg}`);
    push({ t: "error", message: errorMsg, reasons: [] });
  } finally {
    clearInterval(beat);
  }

  const finish = ac.signal.aborted ? "aborted" : String((doneEv as Ev | null)?.finish ?? (errorMsg ? "error" : "stop"));
  // The reason the turn really ends with. A turn that gave up because the model repeated
  // itself ends as stopped, not as a turn that ran out of time.
  let finalFinish = finish;
  const [cur] = await db.select({ status: turnJobs.status, segments: turnJobs.segments, stalls: turnJobs.stalls }).from(turnJobs).where(eq(turnJobs.id, jobId));
  const cancelled = cur?.status === "cancelled" || finish === "aborted";

  if (!cancelled && CARRY_ON.has(finish) && (cur?.segments ?? 0) + 1 < MAX_SEGMENTS) {
    // The text of this segment has to be stored before the progress is measured.
    await flush();
    // A segment that adds no new text made no progress. There are two very different
    // reasons for that, and they are treated very differently:
    //
    //  - The segment ran out of time before the model said anything. The provider is slow,
    //    not broken, so the job simply tries again. This is not a stall.
    //  - The model wrote the same thing again. That is a loop, so it is counted, and the
    //    job stops rather than repeat itself for ever.
    const after = await jobText(jobId);
    if (after.length <= partial.length) {
      // The number of segments in a row that added nothing.
      const stalls = (cur?.stalls ?? 0) + 1;
      // A provider that is slow is given plenty of chances: it may simply be busy, and it
      // will answer eventually. A model that repeats itself is given only a few, because
      // another try would repeat itself too.
      const allowed = finish === "budget" ? 20 : 3;
      if (stalls < allowed) {
        push({ t: "progress", segment: (cur?.segments ?? 0) + 2, reason: finish === "budget" ? "wait" : "retry" });
        await flush();
        await db
          .update(turnJobs)
          .set({ status: "running", segments: (cur?.segments ?? 0) + 1, stalls, leaseUntil: null, finish, updatedAt: new Date() })
          .where(eq(turnJobs.id, jobId));
        return "continue";
      }
      // The turn stops here, but the text it did write is kept: it is saved like any other
      // finished answer, so the user still has it.
      errorMsg =
        finish === "budget"
          ? "The provider did not answer in time, again and again, so the turn was stopped here. Everything it did write is saved."
          : "The turn stopped without adding any new text – the model repeated itself, so it was stopped here. Everything it did write is saved.";
      push({ t: "error", message: errorMsg, reasons: [] });
      doneEv = { t: "done", finish: "stop" };
      finalFinish = "stop";
    } else {
      const stalls = 0;
      push({ t: "progress", segment: (cur?.segments ?? 0) + 2, reason: finish });
      await flush();
      await db
        .update(turnJobs)
        .set({ status: "running", segments: (cur?.segments ?? 0) + 1, stalls, leaseUntil: null, finish, updatedAt: new Date() })
        .where(eq(turnJobs.id, jobId));
      return "continue";
    }
  }

  // The job is finished. The answer is saved before the final event is sent, so the client's
  // own save (which follows that event) replaces it instead of adding a second copy.
  const status = cancelled ? "cancelled" : errorMsg && !doneEv ? "error" : "done";
  // The last events have to be in the database before the answer is read from it, or the
  // answer that is saved would be missing its very last words.
  await flush();
  const text = await jobText(jobId);
  const elapsed = Date.now() - new Date(job.createdAt).getTime();
  const question = [...(base.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
  await saveAnswer(job.chatId, jobId, String(base.model ?? ""), finalFinish, text, question).catch(() => {});
  if (doneEv || status !== "done") {
    push({
      ...(doneEv ?? {}),
      t: "done",
      finish: cancelled ? "aborted" : finalFinish,
      ms: elapsed,
    });
  }
  await flush();
  await db
    .update(turnJobs)
    .set({ status, finish: cancelled ? "aborted" : finalFinish, error: errorMsg, leaseUntil: null, updatedAt: new Date() })
    .where(eq(turnJobs.id, jobId));
  return "finished";
}

/** Reads events after a sequence number. Used by the watch stream, which can reconnect at any point. */
export async function readEvents(jobId: string, after: number, limit = 300) {
  return db
    .select()
    .from(turnEvents)
    .where(and(eq(turnEvents.jobId, jobId), gt(turnEvents.seq, after)))
    .orderBy(asc(turnEvents.seq))
    .limit(limit);
}

/** The watch window closes well before the platform limit; the client reconnects with ?after=. */
const WINDOW_MS = 45_000;
/** A job whose runner has gone silent for this long is poked back to life. */
const STALL_MS = 15_000;

/**
 * Watches a job and hands every event to `onEvent`, in order.
 *
 * Any client can connect at any point: `after` resumes from the last event it has seen, so a
 * refresh or a dropped connection never loses the answer. The watcher also restarts a job
 * whose runner has died, because a serverless hand-off can be lost.
 */
export async function watchJob(opts: {
  jobId: string;
  token: string;
  origin: string;
  after?: number;
  isClosed?: () => boolean;
  onEvent: (ev: Record<string, unknown>) => void;
}) {
  const { jobId, token, origin, onEvent } = opts;
  let afterSeq = Math.max(0, opts.after ?? 0);
  const started = Date.now();
  const closed = () => opts.isClosed?.() === true;
  let sentDone = false;
  while (!closed() && Date.now() - started < WINDOW_MS) {
    // Read the job state first: once it is terminal, every event is already stored, so the
    // events read after it are complete.
    const [live] = await db
      .select({ status: turnJobs.status, leaseUntil: turnJobs.leaseUntil, updatedAt: turnJobs.updatedAt })
      .from(turnJobs)
      .where(eq(turnJobs.id, jobId));
    if (!live) break;
    const rows = await readEvents(jobId, afterSeq, 300);
    for (const r of rows) {
      afterSeq = r.seq;
      const ev = r.ev as Record<string, unknown>;
      if (ev.t === "done") sentDone = true;
      onEvent({ ...ev, seq: r.seq });
    }
    if (TERMINAL.has(live.status)) {
      if (rows.length < 300) {
        if (!sentDone) onEvent({ t: "done", finish: live.status === "cancelled" ? "aborted" : "stop", seq: afterSeq });
        break;
      }
      continue;
    }
    // Restart a stalled job. The update is conditional, so concurrent watchers poke it once.
    const now = new Date();
    if (live.leaseUntil === null || live.leaseUntil < now) {
      const poked = await db
        .update(turnJobs)
        .set({ updatedAt: now })
        .where(
          and(
            eq(turnJobs.id, jobId),
            or(eq(turnJobs.status, "queued"), eq(turnJobs.status, "running")),
            or(isNull(turnJobs.leaseUntil), lt(turnJobs.leaseUntil, now)),
            lt(turnJobs.updatedAt, new Date(now.getTime() - STALL_MS)),
          ),
        )
        .returning({ id: turnJobs.id });
      if (poked.length) triggerRun(origin, jobId, token).catch(() => {});
    }
    if (!rows.length) {
      onEvent({ t: "ping" });
      await new Promise((r) => setTimeout(r, 700));
    }
  }
}
