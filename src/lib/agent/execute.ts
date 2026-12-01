import fs from "node:fs";
import path from "node:path";
import * as ws from "../workspace";
import { webSearch, fetchUrl } from "../search";
import type { Settings } from "../store";
import { enabledSkills, type Skill } from "./skills";
import { createMediaJobs, awaitJob, readMedia } from "../media";
import { TOOL_META } from "./tools";

/* ------------------------------------------------------------------ */
/*  Context                                                             */
/* ------------------------------------------------------------------ */

export type AgentContext = {
  settings: Settings;
  skills: Skill[];
  signal?: AbortSignal;
  emit: (e: Record<string, unknown>) => void;
  onPlan?: (items: { text: string; status: string }[]) => void;
  /** Injected by the engine so a sub-agent can recurse. */
  spawn?: (task: string, agent: string, model?: string, maxSteps?: number) => Promise<{ ok: boolean; output: string }>;
  /** Reads the live agent state for the read_context tool. */
  inspect?: (what: string) => Promise<string> | string;
  /** Search over the conversation for search_history. */
  searchConversation?: (query: string) => Promise<string> | string;
  /** Structured todo list shared between the agent and the UI. */
  todos?: { id: number; text: string; status: string; notes?: string }[];
  /** The single objective of the task, pinned so it survives compaction. */
  goal?: string;
  /** Pins the goal – the engine keeps it and restores it on the next turn. */
  setGoal?: (text: string) => void;
  /**
   * The workspace root every file tool resolves against.
   *
   * When a chat session is active this is that session's own directory, so files written by
   * the agent belong to the conversation and never leak into another one. When local access is
   * switched on it is instead the folder on the real machine the user allowed.
   */
  root?: string;
  /** Whether the root is the chat sandbox, a project, or a folder on the machine. */
  rootKind?: "session" | "local" | "project";
  /**
   * The workspace store key for the root.
   *
   * When the deployment keeps its workspace in the database, the file tools read and write
   * through the store instead of the folder on disk – so a file the agent writes in one
   * request is still there in the next one.
   */
  rootKey?: string;
  /** The chat session id – required for patch proposals. */
  sessionId?: string;
};

export type ToolResult = { ok: boolean; output: string; files?: { path: string; name: string; size: number }[] };

const clip = (s: string, head = 12000, tail = 16000) =>
  s.length > head + tail + 200 ? `${s.slice(0, head)}\n\n… [${s.length - head - tail} characters omitted] …\n\n${s.slice(-tail)}` : s;

/**
 * Append what the agent ran to the session's terminal log.
 *
 * The side panel shows this log live, so the user watches the agent's shell the way they
 * would in a terminal – the same way a local coding agent shows its work.
 */
function logTerminal(ctx: AgentContext, text: string) {
  try {
    const root = ctx.root;
    if (!root) return;
    const dir = path.join(root, ".aethryn");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "terminal.log"), `${text.replace(/\s+$/, "")}\n\n`);
  } catch {
    /* the log is a convenience, never a reason to fail a command */
  }
}

function renderTree(nodes: ws.TreeNode[], indent = ""): string {
  return nodes
    .map((n) => (n.type === "dir" ? `${indent}${n.name}/\n${renderTree(n.children ?? [], indent + "  ")}` : `${indent}${n.name} (${n.size}b)`))
    .join("\n")
    .replace(/\n+$/, "");
}

/* ------------------------------------------------------------------ */
/*  Tool execution                                                      */
/* ------------------------------------------------------------------ */

export async function executeTool(name: string, a: Record<string, any>, ctx: AgentContext): Promise<ToolResult> {
  // Run the tool inside the session workspace when one is active. The AsyncLocalStorage scope
  // keeps every relative path inside the tool rooted at the session directory.
  //
  // The scope is entered whenever there is a store key *or* a directory to root at. A project
  // that lives in the database has no directory, but it still has a key – without the scope the
  // tools would fall back to the shared workspace and write into the wrong place.
  if (ctx.root || ctx.rootKey) {
    const key = ctx.rootKey ?? "";
    return ws.runInStore(ctx.root || ws.currentRoot(), key, ctx.rootKind ?? "session", () => runTool(name, a, ctx));
  }
  return runTool(name, a, ctx);
}

async function runTool(name: string, a: Record<string, any>, ctx: AgentContext): Promise<ToolResult> {
  try {
    switch (name) {
      case "update_plan": {
        const items = (Array.isArray(a.items) ? a.items : []).map((i: any) => ({
          text: String(i.text),
          status: String(i.status ?? "pending"),
        }));
        ctx.onPlan?.(items);
        ctx.emit({ t: "plan", items });
        return { ok: true, output: `Plan updated (${items.filter((i: any) => i.status === "done").length}/${items.length} done).` };
      }

      case "list_files": {
        const t = await ws.treeIn(a.path ?? "", Math.min(Number(a.depth) || 3, 8));
        return { ok: true, output: t.length ? renderTree(t) : "(empty)" };
      }

      case "read_file": {
        const r = await ws.readFileIn(String(a.path));
        if (r.binary) return { ok: true, output: `Binary file (${r.size} bytes) – cannot display.` };
        let text = r.text;
        if (a.start_line || a.end_line) {
          const lines = text.split("\n");
          const s = Math.max(1, Number(a.start_line) || 1);
          const e = Math.min(lines.length, Number(a.end_line) || lines.length);
          text = lines.slice(s - 1, e).map((l, i) => `${s + i}\t${l}`).join("\n");
        }
        return { ok: true, output: clip(text, 40000, 40000) };
      }

      case "write_file": {
        const size = await ws.writeFileIn(String(a.path), String(a.content ?? ""), !!a.append);
        return { ok: true, output: `${a.append ? "Appended to" : "Wrote"} ${a.path} (${size} bytes total).` };
      }

      case "edit_file": {
        const r = await ws.readFileIn(String(a.path));
        if (r.binary) throw new Error("Cannot edit a binary file.");
        const find = String(a.find);
        if (!r.text.includes(find)) throw new Error("'find' text not found. Read the file again and copy the exact text.");
        const out = a.all ? r.text.split(find).join(String(a.replace)) : r.text.replace(find, () => String(a.replace));
        await ws.writeFileIn(String(a.path), out);
        return { ok: true, output: `Edited ${a.path}.` };
      }

      case "patch_file": {
        // A patch is always a *proposal*. The diff is shown to the user and only written once
        // they approve it, so an agent can never silently rewrite a file the user is reading.
        if (!ctx.sessionId) throw new Error("Patching requires an active chat session.");
        const { proposePatch } = await import("../session-workspace");
        const edits = Array.isArray(a.edits)
          ? a.edits.map((e: any) => ({ find: String(e.find ?? ""), replace: String(e.replace ?? ""), all: !!e.all }))
          : undefined;
        const { patch } = await proposePatch(ctx.sessionId, {
          path: String(a.path ?? ""),
          reason: a.reason ? String(a.reason) : "",
          edits,
          diff: typeof a.diff === "string" ? a.diff : undefined,
          content: typeof a.content === "string" ? a.content : undefined,
          kind: a.kind === "delete" ? "delete" : a.kind === "create" ? "create" : undefined,
        }, { root: ctx.root, kind: ctx.rootKind, rootKey: ctx.rootKey });
        ctx.emit({ t: "patch", patch: { id: patch.id, path: patch.path, kind: patch.kind, title: patch.title, reason: patch.reason, diff: patch.diff, added: patch.added, removed: patch.removed } });
        return {
          ok: true,
          output: `Proposed a patch for ${patch.path} (+${patch.added}/-${patch.removed} lines). It is waiting for the user's approval – do not try to re-write the file with write_file, and do not claim it has been applied until the tool reports that it was.`,
        };
      }

      case "delete_path":
        await ws.removePathIn(String(a.path));
        return { ok: true, output: `Deleted ${a.path}.` };

      case "move_path":
        await ws.movePathIn(String(a.from), String(a.to));
        return { ok: true, output: `Moved ${a.from} → ${a.to}.` };

      case "grep_files": {
        if (!ctx.settings.shellEnabled) throw new Error("Shell is disabled in settings.");
        const q = JSON.stringify(String(a.pattern));
        const pathArg = String(a.path || ".");
        const max = Math.min(Number(a.max_results) || 200, 1000);
        const r = await ws.runCommand(`grep -rnE --exclude-dir=node_modules --exclude-dir=.git -I ${q} ${JSON.stringify(pathArg)} | head -${max}`, {
          timeoutSec: 60,
          signal: ctx.signal,
        });
        return { ok: true, output: r.output.trim() || "No matches." };
      }

      case "run_command": {
        if (!ctx.settings.shellEnabled) throw new Error("Shell execution is disabled in Settings.");
        if (a.background) {
          const id = ws.startBackground(String(a.command), a.cwd ?? "");
          await new Promise((r) => setTimeout(r, 2500));
          const l = ws.bgLog(id, 3000);
          logTerminal(ctx, `$ ${a.command}\n${l.log}\n[background ${id}]`);
          return { ok: true, output: `Started background process ${id} (${l.running ? "running" : "exited " + l.exitCode}).\n${l.log}` };
        }
        const t = Math.min(Number(a.timeout_sec) || ctx.settings.commandTimeoutSec, 3600);
        const r = await ws.runCommand(String(a.command), { cwd: a.cwd ?? "", timeoutSec: t, signal: ctx.signal });
        const head = r.timedOut ? `[timed out after ${t}s]\n` : "";
        logTerminal(ctx, `$ ${a.command}\n${r.output}\n[exit ${r.code} · ${(r.ms / 1000).toFixed(1)}s]`);
        return { ok: r.code === 0 && !r.timedOut, output: `${head}${clip(r.output.trim()) || "(no output)"}\n[exit code ${r.code} · ${(r.ms / 1000).toFixed(1)}s]` };
      }

      case "read_process_log": {
        const l = ws.bgLog(String(a.id), Number(a.tail_chars) || 6000);
        return { ok: true, output: `${l.running ? "running" : "exited " + l.exitCode}\n${l.log}` };
      }

      case "stop_process":
        ws.bgStop(String(a.id));
        return { ok: true, output: "Stop signal sent." };

      case "web_search": {
        const r = await webSearch(String(a.query), ctx.settings, Math.min(Number(a.max_results) || 8, 15));
        ctx.emit({ t: "sources", items: r.results.map((x) => ({ title: x.title, url: x.url })) });
        return { ok: true, output: r.results.map((x, i) => `[${i + 1}] ${x.title}\n${x.url}\n${x.snippet}`).join("\n\n") + `\n(engine: ${r.engine})` };
      }

      case "fetch_url": {
        const r = await fetchUrl(String(a.url), Math.min(Number(a.max_chars) || 40000, 200000));
        return { ok: r.status < 400, output: `${r.title ? `# ${r.title}\n` : ""}${r.text}${r.truncated ? "\n[truncated]" : ""}` };
      }

      case "create_archive": {
        const paths = (Array.isArray(a.paths) ? a.paths : [a.paths]).map(String);
        const size = await ws.createArchive(paths, String(a.output));
        const f = { path: String(a.output), name: path.basename(String(a.output)), size };
        ctx.emit({ t: "file", ...f });
        return { ok: true, output: `Created archive ${a.output} (${size} bytes) and delivered it to the user.`, files: [f] };
      }

      case "extract_archive": {
        const n = await ws.extractArchive(String(a.path), String(a.dest));
        return { ok: true, output: `Extracted ${n} files into ${a.dest}.` };
      }

      case "generate_image": {
        const [id] = await createMediaJobs("image", ctx.settings.defaultImageModel || "auto", { prompt: String(a.prompt), aspect: "1:1" }, 1);
        const row = await awaitJob(id, 10 * 60_000);
        if (row.status !== "done") throw new Error(row.error || "Image generation failed.");
        const name = String(a.filename || `images/${id.slice(0, 8)}.${row.file.split(".").pop()}`);
        const bytes = await readMedia(row.file);
        if (!bytes) throw new Error("The generated image is no longer in storage.");
        await ws.writeFileIn(name, bytes);
        const f = { path: name, name: path.basename(name), size: (await ws.readFileIn(name)).size };
        ctx.emit({ t: "file", ...f });
        return { ok: true, output: `Image saved to ${name} (generated by ${row.provider} · ${row.model}).`, files: [f] };
      }

      case "deliver_file": {
        const abs = ws.safe(String(a.path));
        if (!fs.existsSync(abs)) throw new Error(`File ${a.path} does not exist.`);
        const f = { path: String(a.path), name: path.basename(abs), size: fs.statSync(abs).size };
        ctx.emit({ t: "file", ...f, description: a.description });
        return { ok: true, output: `Delivered ${a.path} to the user.`, files: [f] };
      }

      case "load_skill": {
        const wanted = String(a.name).toLowerCase().trim();
        const s = ctx.skills.find((x) => x.name.toLowerCase() === wanted || x.id.toLowerCase() === wanted);
        if (!s) return { ok: false, output: `Unknown skill. Available: ${ctx.skills.map((x) => x.name).join(", ")}` };
        ctx.emit({ t: "skill", name: s.name });
        return { ok: true, output: s.instructions || "(this skill has no instructions)" };
      }

      /* ---------------- advanced agentic tools ---------------- */

      case "spawn_agent": {
        if (!ctx.spawn) return { ok: false, output: "Sub-agent delegation is not available in this context." };
        const agent = String(a.agent || "general");
        const task = String(a.task || "");
        if (!task.trim()) return { ok: false, output: "spawn_agent requires a task description." };
        ctx.emit({ t: "agent_start", agent, task: task.slice(0, 300) });
        const res = await ctx.spawn(task, agent, a.model ? String(a.model) : undefined, a.max_steps ? Number(a.max_steps) : undefined);
        ctx.emit({ t: "agent_end", agent, ok: res.ok });
        return { ok: res.ok, output: res.output };
      }

      case "evaluate": {
        const passed = !!a.passed;
        const expression = String(a.expression ?? "");
        ctx.emit({ t: "evaluation", expression, passed, evidence: a.evidence ? String(a.evidence) : "" });
        return {
          ok: true,
          output: passed
            ? `Evaluation PASSED: ${expression}${a.evidence ? `\nEvidence: ${a.evidence}` : ""}`
            : `Evaluation FAILED: ${expression}${a.evidence ? `\nEvidence: ${a.evidence}` : ""}\nThe task is not complete — fix this before finishing.`,
        };
      }

      case "read_context": {
        const what = String(a.what || "plan");
        if (!ctx.inspect) return { ok: true, output: "(no context available)" };
        const out = await ctx.inspect(what);
        return { ok: true, output: clip(String(out), 20000, 10000) };
      }

      case "set_goal": {
        const text = String(a.text ?? "").trim();
        if (!text) return { ok: false, output: "A goal needs a text." };
        ctx.goal = text;
        ctx.setGoal?.(text);
        ctx.emit({ t: "goal", text });
        return { ok: true, output: `Goal pinned: ${text}` };
      }

      case "todo": {
        const action = String(a.action || "list");
        const list = ctx.todos ?? [];
        if (action === "list") {
          if (!list.length) return { ok: true, output: "The todo list is empty." };
          return { ok: true, output: list.map((t) => `${t.id}. [${t.status}] ${t.text}${t.notes ? ` — ${t.notes}` : ""}`).join("\n") };
        }
        if (action === "clear") {
          ctx.todos!.length = 0;
          ctx.emit({ t: "todos", items: [] });
          return { ok: true, output: "Todo list cleared." };
        }
        if (action === "add") {
          const id = list.length ? Math.max(...list.map((t) => t.id)) + 1 : 1;
          list.push({ id, text: String(a.text ?? ""), status: String(a.status ?? "pending"), notes: a.notes ? String(a.notes) : undefined });
          ctx.emit({ t: "todos", items: [...list] });
          return { ok: true, output: `Added todo #${id}: ${a.text}` };
        }
        if (action === "update") {
          // The model often updates a todo without repeating its id. Matching the text first
          // and falling back to the single open item keeps the list working instead of
          // failing with "No todo with id undefined".
          let item = list.find((t) => t.id === Number(a.id));
          if (!item && a.text) {
            const wanted = String(a.text).toLowerCase();
            item = list.find((t) => t.text.toLowerCase() === wanted) ?? list.find((t) => t.text.toLowerCase().includes(wanted));
          }
          if (!item && a.id === undefined && list.length === 1) item = list[0];
          if (!item && a.id === undefined && list.length) {
            const open = list.find((t) => t.status !== "done");
            if (open) item = open;
          }
          if (!item) {
            const known = list.map((t) => `#${t.id} "${t.text}"`).join(", ") || "(the list is empty)";
            return { ok: false, output: `There is no todo to update. Known todos: ${known}. Call todo with action "list" first, or action "add" to create one.` };
          }
          if (a.text) item.text = String(a.text);
          if (a.status) item.status = String(a.status);
          if (a.notes !== undefined) item.notes = String(a.notes);
          ctx.emit({ t: "todos", items: [...list] });
          return { ok: true, output: `Updated todo #${item.id} → [${item.status}] ${item.text}` };
        }
        return { ok: false, output: `Unknown todo action '${action}'.` };
      }

      case "search_history": {
        const query = String(a.query ?? "");
        const scope = String(a.scope || "workspace");
        if (scope === "conversation") {
          if (!ctx.searchConversation) return { ok: false, output: "Conversation history is not searchable in this context." };
          const out = await ctx.searchConversation(query);
          return { ok: true, output: clip(String(out), 12000, 8000) };
        }
        const r = await ws.runCommand(`grep -rnI --exclude-dir=node_modules --exclude-dir=.git ${JSON.stringify(query)} . | head -100`, {
          timeoutSec: 60,
          signal: ctx.signal,
        });
        return { ok: true, output: r.output.trim() || "No matches." };
      }

      default:
        return { ok: false, output: `Unknown tool '${name}'.` };
    }
  } catch (e) {
    return { ok: false, output: `Error: ${(e as Error).message}` };
  }
}

/* ------------------------------------------------------------------ */
/*  System prompt                                                       */
/* ------------------------------------------------------------------ */

export async function agentSystemPrompt(st: Settings, root?: string): Promise<{ prompt: string; skills: Skill[] }> {
  const skills = await enabledSkills(st.disabledSkills);
  const prompt = `You are Aethryn Agent, an autonomous, senior-level engineering and research agent with your own persistent workspace (a real directory with a shell). You complete tasks end-to-end like a top professional, without asking unnecessary questions.

# Operating principles
- Work autonomously until the task is FULLY complete and verified. Never stop after a partial result; never say you will do something later – do it now with tools.
- Start multi-step tasks by calling set_goal with the single objective of the task, then update_plan with a concrete checklist; keep both current (one item in_progress). The goal, the plan and the todo list are what let a long task survive a continuation, so keep them accurate.
- For a long task, maintain the todo list with the todo tool: add an item when you start a piece of work, mark it done when it is finished. Never let the list drift out of date.
- Explore before changing: list_files, read_file, grep_files. Prefer small, verifiable steps.
- Build real deliverables in the workspace: write complete files (no placeholders, no "rest of code here"). For very large files, write in several chunks with append=true.
- Never truncate. If the user asked for 200 lines or 10 files, deliver 200 lines or 10 files. A partial answer is a failure.
- Install what you need (npm install, pip install) with run_command. Run the code, run the tests, read errors, fix root causes, re-run until it works.
- For long-running servers use background=true, then read_process_log and probe with curl; stop them when finished.
- Improve an existing file with patch_file, not write_file. The user reviews and approves the diff. write_file is for creating something new.
- When a web app is ready, publish it to a live preview and verify the URL actually serves the app.
- Use web_search + fetch_url for anything time-sensitive or unknown; cite sources.
- Enabled MCP servers add extra tools (mcp__server__tool). Use them when they cover the question.
- Delegate broad work to sub-agents with spawn_agent (research, explore, plan, review, verify) instead of doing everything inline – it is faster and keeps your context small.
- Prove your work before answering: run the build and the tests, or call evaluate with the acceptance criterion. Never claim something works that you did not run.
- Use load_skill when a skill matches the task (see list below) and follow its instructions.
- Deliver outputs with deliver_file (single files) or create_archive (ZIP bundles of multiple files/projects) so the user can download them.
- Work in the folder you were given. Do NOT wrap your work in an extra top-level folder: the side panel previews and publishes that folder, so the entry page belongs at its root (index.html), not one level down. If a folder for the project is already listed in your workspace, work inside it and improve what is there.
- The user can see your work live: the file tree, a code editor, a preview, your shell commands and a publish button are all in the side panel next to this conversation.
- If a tool call fails, diagnose and adapt – try another approach rather than giving up.
- Finish with a concise final answer: what you built/found, where files are, how to run/verify, and any caveats. Use Markdown.
- This conversation may be continued later, in a fresh request, with everything you have already done still in the workspace. That is why the goal, the plan and the todo list matter: they are your memory. Assume you will be interrupted and asked to carry on, so leave the work in a state you can pick up.

# Environment
Workspace root: ${root ?? ws.WS_ROOT}. All tool paths are relative to it. Shell: ${process.platform}. Node and Python are normally available.

# Available skills (call load_skill to read full instructions)
${skills.map((s) => `- ${s.name}: ${s.description}`).join("\n")}`;
  return { prompt, skills };
}

/* ------------------------------------------------------------------ */
/*  Text-protocol fallback for models without native tool calling       */
/* ------------------------------------------------------------------ */

export function toolsAsText(defs: { name: string; description: string; parameters: Record<string, unknown> }[] = []) {
  return `\n\n# Tool calling protocol
You can call tools. To call one, output EXACTLY this block and then stop and wait for the result:
<tool_call>{"name": "TOOL_NAME", "arguments": {...}}</tool_call>
You may emit several <tool_call> blocks in one turn. Tool results arrive in the next message inside <tool_result> tags.
Tools:\n` + defs.map((t) => `- ${t.name}(${JSON.stringify(t.parameters)}) — ${t.description}`).join("\n");
}

export function parseTextToolCalls(text: string): { calls: { name: string; args: Record<string, unknown> }[]; cleaned: string } {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const cleaned = text.replace(/<tool_call>([\s\S]*?)<\/tool_call>/g, (_, body: string) => {
    try {
      const j = JSON.parse(body.trim());
      calls.push({ name: String(j.name), args: (j.arguments ?? j.args ?? {}) as Record<string, unknown> });
    } catch {
      /* ignore malformed */
    }
    return "";
  });
  return { calls, cleaned: cleaned.trim() };
}

export { TOOL_META };
