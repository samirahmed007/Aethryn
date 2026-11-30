import { runCommand } from "@/lib/workspace";
import { getSettings, addLog } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const { command, cwd, timeoutSec } = await req.json();
  const st = await getSettings();
  if (!st.shellEnabled) return new Response("Shell execution is disabled in Settings.\n[exit 126]", { status: 403 });
  const enc = new TextEncoder();
  const ac = new AbortController();
  req.signal.addEventListener("abort", () => ac.abort());
  const stream = new ReadableStream({
    async start(ctrl) {
      try {
        const r = await runCommand(String(command), {
          cwd: cwd ?? "",
          timeoutSec: Number(timeoutSec) || st.commandTimeoutSec,
          signal: ac.signal,
          onData: (s) => {
            try {
              ctrl.enqueue(enc.encode(s));
            } catch { /* closed */ }
          },
        });
        if (r.code !== 0) await addLog("warn", "terminal", `Command exited with ${r.code}${r.timedOut ? " (timed out)" : ""}: ${String(command).slice(0, 120)}`, { tail: r.output.slice(-600) });
        ctrl.enqueue(enc.encode(`\n[exit ${r.code}${r.timedOut ? " · timed out" : ""} · ${(r.ms / 1000).toFixed(1)}s]\n`));
      } catch (e) {
        ctrl.enqueue(enc.encode(`\n[error] ${(e as Error).message}\n`));
      }
      try {
        ctrl.close();
      } catch { /* */ }
    },
    cancel() {
      ac.abort();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
