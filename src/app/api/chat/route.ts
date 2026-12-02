import { type ChatReq } from "@/lib/engine";
import { ensureSeed } from "@/lib/store";
import { createJob, saveQuestion, triggerRun, watchJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The plain chat endpoint.
 *
 * It answers in the same NDJSON the playground reads, but the turn behind it is a server-side
 * job – the very same one the playground uses. So an API call is not cut short by a platform
 * timeout: the work carries on in one segment after the other, the answer is saved even if the
 * caller goes away, and the turn never asks the user to press Continue.
 *
 * The first line carries the job id and its token. A caller that loses the connection can watch
 * the turn again at /api/jobs/<id>/events?after=<seq> with that token and miss nothing.
 */
export async function POST(req: Request) {
  await ensureSeed();
  const body = (await req.json()) as ChatReq;
  if (!Array.isArray(body.messages)) {
    return new Response(JSON.stringify({ error: "A chat request needs a messages array." }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  // Ensure the session workspace exists before the agent starts writing into it.
  if (body.sessionId) {
    try {
      const { sessionRoot } = await import("@/lib/session-workspace");
      sessionRoot(body.sessionId);
    } catch {
      /* an invalid session id simply falls back to the shared workspace */
    }
  }

  const { id, token } = await createJob(body);
  const question = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
  await saveQuestion(body.sessionId ?? "", id, question).catch(() => {});
  await triggerRun(new URL(req.url).origin, id, token);

  const enc = new TextEncoder();
  let closed = false;
  req.signal.addEventListener("abort", () => (closed = true));
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => {
        try {
          ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
        } catch {
          closed = true;
        }
      };
      send({ t: "job", id, token });
      try {
        await watchJob({
          jobId: id,
          token,
          origin: new URL(req.url).origin,
          isClosed: () => closed,
          onEvent: send,
        });
      } catch {
        /* the database or the connection failed – the caller can watch the job again */
      } finally {
        try {
          ctrl.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
