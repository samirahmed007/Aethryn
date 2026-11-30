import fs from "node:fs";
import path from "node:path";
import { json, wrap } from "@/lib/api";
import { sessionRoot } from "@/lib/session-workspace";
import { runCommand, runInRootKind } from "@/lib/workspace";
import { getSettings, addLog } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The terminal that belongs to one chat.
 *
 * Whatever the agent runs is appended to a log next to the session, so the side panel can
 * show the same commands and their output the user would see in a local coding agent.
 */

function logPath(root: string): string {
  return path.join(root, ".aethryn", "terminal.log");
}

export const GET = wrap(async (_req, params) => {
  const id = String(params.id ?? "");
  if (!id) return json({ log: "" });
  let root: string;
  try {
    root = sessionRoot(id);
  } catch {
    return json({ log: "", error: "Invalid session." });
  }
  try {
    const log = fs.readFileSync(logPath(root), "utf8");
    return json({ log: log.slice(-120000), size: log.length });
  } catch {
    return json({ log: "" });
  }
});

export const POST = wrap(async (req, params) => {
  const id = String(params.id ?? "");
  const b = await req.json();
  const command = String(b.command ?? "").trim();
  if (!command) return json({ ok: false, output: "No command given." });
  const st = await getSettings();
  if (!st.shellEnabled) return new Response("Shell execution is disabled in Settings.\n[exit 126]", { status: 403 });

  const root = sessionRoot(id);
  const cwd = String(b.cwd ?? "");
  const enc = new TextEncoder();
  const ac = new AbortController();
  req.signal.addEventListener("abort", () => ac.abort());

  const stream = new ReadableStream({
    async start(ctrl) {
      const write = (s: string) => {
        try {
          ctrl.enqueue(enc.encode(s));
        } catch {
          /* closed */
        }
      };
      try {
        fs.mkdirSync(path.join(root, ".aethryn"), { recursive: true });
        fs.appendFileSync(logPath(root), `$ ${command}\n`);
        const r = await runInRootKind(root, "session", () =>
          runCommand(command, { cwd, timeoutSec: Math.min(Number(b.timeoutSec) || st.commandTimeoutSec, 300), signal: ac.signal, onData: write }),
        );
        fs.appendFileSync(logPath(root), `${r.output}\n[exit ${r.code}]\n\n`);
        if (r.code !== 0) await addLog("warn", "terminal", `Command exited with ${r.code}: ${command.slice(0, 120)}`, { tail: r.output.slice(-600) });
        write(`\n[exit ${r.code}${r.timedOut ? " · timed out" : ""} · ${(r.ms / 1000).toFixed(1)}s]\n`);
      } catch (e) {
        write(`\n[error] ${(e as Error).message}\n`);
      }
      try {
        ctrl.close();
      } catch {
        /* already closed */
      }
    },
    cancel() {
      ac.abort();
    },
  });

  return new Response(stream, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
});
