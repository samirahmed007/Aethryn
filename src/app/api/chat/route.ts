import { converse, type ChatReq } from "@/lib/engine";
import { ensureSeed, addLog } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  await ensureSeed();
  const body = (await req.json()) as ChatReq;
  // Ensure the session workspace exists before the agent starts writing into it.
  if (body.sessionId) {
    try {
      const { sessionRoot } = await import("@/lib/session-workspace");
      sessionRoot(body.sessionId);
    } catch {
      /* an invalid session id simply falls back to the shared workspace */
    }
  }
  const enc = new TextEncoder();
  const ac = new AbortController();
  req.signal.addEventListener("abort", () => ac.abort());
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => {
        try {
          ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
        } catch { /* client gone */ }
      };
      ping = setInterval(() => send({ t: "ping" }), 15000);
      try {
        for await (const ev of converse(body, ac.signal)) send(ev);
      } catch (e) {
        await addLog("error", "playground", `Engine crashed: ${(e as Error).message}`);
        send({ t: "error", message: (e as Error).message, reasons: [] });
      } finally {
        clearInterval(ping);
        try {
          ctrl.close();
        } catch { /* */ }
      }
    },
    cancel() {
      ac.abort();
      clearInterval(ping);
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
