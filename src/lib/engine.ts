import { runChat, streamEvents, estimateTokens, completeText, RouterError, targetLabel, type Needs } from "./router";
import { getSettings, addLog, recordRequest } from "./store";
import {
  executeTool,
  agentSystemPrompt,
  toolsAsText,
  parseTextToolCalls,
  type AgentContext,
} from "./agent/execute";
import { TOOL_DEFS, allowedTools, toolDefsFor, TOOL_META } from "./agent/tools";
import { subAgent, subAgentPrompt, SUBAGENTS } from "./agent/subagents";
import { rankSkills, type Skill } from "./agent/skills";
import { webSearch, fetchUrl } from "./search";
import { estimateCost } from "./pricing";
import { looksTruncated, looksTruncatedAfter } from "./output";
import { localAccess } from "./local-env";
import { listMcpTools, callTool, ensureConnected, type McpServerConfig } from "./mcp";
import { loadAgentSession, saveAgentSession, mergeTranscript, type AgentMessage, type AgentPlan, type AgentTodo } from "./agent-session";

export type Attachment = { name: string; type: string; size: number; kind: "image" | "text" | "archive" | "file"; dataUrl?: string; text?: string; workspacePath?: string };
export type ClientMsg = { role: "user" | "assistant"; content: string; attachments?: Attachment[] };
export type ChatReq = {
  messages: ClientMsg[];
  model: string;
  mode?: { thinking?: boolean; web?: boolean; agent?: boolean };
  options?: { temperature?: number; systemPrompt?: string; maxSteps?: number; language?: string };
  /** The chat session id – every file the agent writes lives in this session's own workspace. */
  sessionId?: string;
  /**
   * The revision of the conversation.
   *
   * It changes when the user edits or regenerates a turn. The agent's memory is only valid for
   * the revision it was built for, so a changed revision starts a clean transcript instead of
   * continuing from something that no longer exists.
   */
  epoch?: number;
  /**
   * Continue the task that is already running.
   *
   * The client sets this when the user presses *Continue* after a cut-off answer. The agent
   * then resumes from its own memory – the plan, the todo list and everything it already did –
   * instead of beginning a new task.
   */
  resume?: boolean;
  /**
   * The answer so far, when the turn continues one that was cut off.
   *
   * A server-side job runs in segments. Each segment gets the whole answer the job has produced
   * so far, so the engine can tell a model that restarts from the top from one that really
   * continues, and drop the repeated part instead of showing it twice.
   *
   * This is used to recognise a repeat – it is never put into the model's context.
   */
  priorText?: string;
  /**
   * The tail of the answer, carried into this segment as the context it continues from.
   *
   * Only the tail is carried: the answer itself is kept by the job, event by event, and can
   * be as long as the task takes. Sending all of it again with every segment would build a
   * request that no model could accept, so the context of a segment stays the same size
   * however long the task runs.
   */
  carryText?: string;
  /**
   * The turn runs as a server-side job.
   *
   * A job carries on by itself, so the memory of the task is kept small enough for the work to
   * continue for as long as it takes, and the turn never asks the user to press Continue.
   */
  job?: boolean;
};

type OAMsg = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string; carry?: boolean };
type Ev = Record<string, unknown>;

/** A newline, kept in one place so the prompts stay readable. */
const NL = "\n";

/**
 * What a turn that continues another one is told.
 *
 * It is a constant so it can be recognised in the memory of a session and left out of it:
 * it is an instruction to the model, not something the user said.
 */
const RESUME_INSTRUCTION =
  "Continue the task from exactly where you stopped. Do not repeat what you already did, do not restart the plan, do not ask what to do next – you already know what the task is.";

const BASE_PROMPT = `You are a world-class AI assistant inside Aethryn. Be accurate, thorough and direct. Always produce COMPLETE outputs – never truncate, never write "rest of code here" or placeholders; if the answer is very long, keep going until it is finished.
Formatting: use GitHub-flavoured Markdown. Put all code in fenced blocks with a language tag. When delivering files, give each its own fenced block and add the intended path in the fence info string, e.g. \`\`\`python path=src/app.py. For diagrams use \`\`\`mermaid. For web previews use complete self-contained \`\`\`html blocks.`;

function toOA(msgs: ClientMsg[]): OAMsg[] {
  return msgs.map((m) => {
    if (m.role === "assistant") return { role: "assistant", content: m.content.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, "").trim() || "(no text)" };
    let text = m.content;
    const parts: unknown[] = [];
    for (const a of m.attachments ?? []) {
      if (a.kind === "image" && a.dataUrl) parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
      else if (a.text != null) text += `\n\n<attachment name="${a.name}" type="${a.type || a.kind}" size="${a.size}"${a.workspacePath ? ` workspace_path="${a.workspacePath}"` : ""}>\n${a.text}\n</attachment>`;
      else if (a.workspacePath) text += `\n\n[Attached file "${a.name}" (${a.type}, ${a.size} bytes) saved in the workspace at ${a.workspacePath}]`;
      else text += `\n\n[Attached file "${a.name}" (${a.type}, ${a.size} bytes) – content not readable as text]`;
    }
    if (!parts.length) return { role: "user", content: text };
    return { role: "user", content: [{ type: "text", text }, ...parts] };
  });
}

const msgChars = (m: OAMsg) => (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
/**
 * How much of the context window the conversation uses.
 *
 * Tool calls and tool results count – a file the agent read is just as much context as a
 * paragraph of the user's question, and leaving them out makes the estimate far too low.
 */
const estimate = (msgs: OAMsg[]) =>
  estimateTokens(
    msgs
      .map((m) => {
        const body = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
        const calls = m.tool_calls ? JSON.stringify(m.tool_calls) : "";
        return calls ? `${body}\n${calls}` : body;
      })
      .join("\n"),
  );

/**
 * Keeps the memory of a job from growing without a bound.
 *
 * A job runs for as long as the task takes, and every segment adds the answer it wrote to
 * the memory of the session. Left alone, that memory would grow until no model could accept
 * the request any more. The prose of the answer is therefore dropped from the memory: the
 * answer itself is kept by the job, event by event, and the next segment is given the tail
 * of it as context. The tool transcript – which is the state of the work – is kept in full.
 */
function boundTranscript(msgs: OAMsg[], job: boolean): AgentMessage[] {
  const out = msgs.filter((m) => m.role !== "system") as AgentMessage[];
  if (!job) return out;
  return out.filter((m) => {
    // The instructions to carry on are not something the user said, so they are not kept.
    if (m.role === "user" && isContinueInstruction(m.content)) return false;
    // The prose of the answer is not kept: the answer itself is kept by the job, event by
    // event, and the next segment is given its tail as the context it continues from.
    if (m.role === "assistant" && !m.tool_calls) return false;
    return true;
  });
}

/**
 * Whether a message is one of the instructions the engine gives itself.
 *
 * They are instructions to the model, not something the user said, so they do not belong in
 * the memory of a conversation.
 */
function isContinueInstruction(content: unknown): boolean {
  if (typeof content !== "string") return false;
  return content === RESUME_INSTRUCTION || content.startsWith("Continue EXACTLY from where your previous message was cut off.");
}

/**
 * Drops the oldest part of a conversation when the summary of it cannot be written.
 *
 * The summary is made by the model itself, so it can fail when the provider is down or out
 * of quota. A task must not die because of that, so the oldest messages are simply dropped
 * instead – the work continues, with less memory.
 */
function hardTrim(msgs: OAMsg[], budget: number): OAMsg[] {
  const sys = msgs.filter((m) => m.role === "system");
  const rest = msgs.filter((m) => m.role !== "system");
  const kept: OAMsg[] = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const m = rest[i];
    const copy: OAMsg = { ...m };
    const text = typeof copy.content === "string" ? copy.content : JSON.stringify(copy.content ?? "");
    // A single message that does not fit is cut down to its newest part.
    if (estimate([...sys, ...kept, copy]) > budget && text.length > 4000) {
      copy.content = text.slice(-Math.max(2000, Math.floor(budget * 2)));
    }
    kept.unshift(copy);
    // The oldest message goes first, until the rest fits.
    while (estimate([...sys, ...kept]) > budget && kept.length > 1) kept.shift();
  }
  return [...sys, ...kept];
}

async function summarizeChunks(model: string, text: string, what: string, signal?: AbortSignal): Promise<string> {
  const CH = 40000;
  if (text.length <= CH) {
    const r = await completeText(model, [
      {
        role: "system",
        content:
          `Condense the following ${what}. This is a running engineering task, so the summary has to be usable by someone who has to continue the work without reading the original.` +
          `Keep: the task and its acceptance criteria, every decision and constraint, every file path that was created or changed and what it now contains, every command that was run and its outcome, the plan and the state of every sub-task, and exactly what still remains to be done.` +
          `Drop: long file contents (the files are in the workspace – keep only the path and a one-line description), repeated output, and pleasantries.` +
          `Output only the condensed text, as compact notes.`,
      },
      { role: "user", content: text },
    ], { signal, source: "compaction", temperature: 0.1 });
    return r.text;
  }
  const out: string[] = [];
  for (let i = 0; i < text.length; i += CH) out.push(await summarizeChunks(model, text.slice(i, i + CH), what, signal));
  return out.join("\n\n");
}

async function compact(msgs: OAMsg[], budget: number, model: string, signal?: AbortSignal): Promise<OAMsg[]> {
  const sys = msgs.filter((m) => m.role === "system");
  const rest = msgs.filter((m) => m.role !== "system");
  const keepN = Math.min(4, rest.length);
  let cut = rest.length - keepN;
  while (cut > 0 && rest[cut]?.role === "tool") cut--;
  const old = rest.slice(0, cut);
  let kept = rest.slice(cut);
  const out: OAMsg[] = [...sys];
  if (old.length) {
    const transcript = old
      .map((m) => {
        const body = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
        // A tool result is often a whole file or a whole listing. The summary needs the path
        // and the fact of the change, not the bytes – they are in the workspace.
        const head = m.role === "tool" ? body.slice(0, 2500) : body;
        return `${m.role.toUpperCase()}: ${head}`;
      })
      .join("\n\n");
    const summary = await summarizeChunks(model, transcript, "earlier conversation", signal);
    out.push(
      { role: "user", content: `[Summary of the earlier part of this task, condensed to fit the context window. It is a continuation – the work above already exists in the workspace.]\n${summary}` },
      { role: "assistant", content: "Understood. I have the earlier context and will carry on from there." },
    );
  }
  // shrink very large remaining messages (largest first)
  kept = [...kept];
  for (let guard = 0; guard < 6 && estimate([...out, ...kept]) > budget; guard++) {
    let bi = -1;
    let bl = 0;
    kept.forEach((m, i) => {
      const l = msgChars(m);
      if (l > bl && m.role !== "system") (bl = l), (bi = i);
    });
    if (bi < 0 || bl < 6000) break;
    const m = kept[bi];
    const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    const head = text.slice(0, 3000);
    const summary = await summarizeChunks(model, text.slice(3000), "long content (keep key details)", signal);
    kept[bi] = { ...m, content: `${head}\n\n[…condensed…]\n${summary}` };
  }
  return [...out, ...kept];
}

/**
 * The resume instruction used when a turn was cut off.
 *
 * It repeats the tail of what was already written so the model knows precisely where to pick
 * up. Without the tail, a model tends to restart the section from the top, which duplicates
 * work and makes a long answer look like it was "reset" half way through.
 */
const resumePrompt = (partial: string) => {
  const tail = partial.slice(-700).replace(/```/g, "'''");
  return `Continue EXACTLY from where your previous message was cut off. It ended with:\n"""\n${tail}\n"""\nRules: do not repeat anything already written, do not restate prior content, do not add a preamble – output only the very next characters.`;
};

/**
 * How many leading characters of a continuation turn are buffered so a model that restarts
 * from the top can be de-duplicated before the user ever sees the repeat.
 */
const DEDUPE_WINDOW = 16384;

/**
 * How many leading characters of a continuation are held back before they are shown.
 *
 * Kept small on purpose: a continuation held for 16 KB shows the user nothing for most of a
 * minute. A model that restarts from the top copies text verbatim, so a short window is enough
 * to recognise the repeat.
 */
const DEDUPE_HOLD = 320;

/**
 * How much of the answer is carried into the next request as context.
 *
 * The answer itself is unlimited – a job keeps it event by event and saves it in full. Only
 * the context the model sees is bounded, so a task that runs for hours does not build a
 * request that no model could accept.
 */
export const CARRY_WINDOW = 32_000;

/**
 * How many characters two texts share at their beginning.
 */
function commonPrefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * Keeps the repeat a continuation produces out of the answer.
 *
 * A model that continues an answer normally picks up where it stopped, so the overlap sits at
 * the seam and a short window finds it. A model that has lost track starts the answer from
 * the top again, so the repeat sits at the *beginning* of the answer – which, for a long
 * answer, is far outside that window. The whole answer is compared here, so the repeat is
 * caught however long the answer is, and only genuinely new text reaches the user.
 */
class RepeatGuard {
  /** The text held back while it is not yet known whether it is a repeat. */
  private held = "";
  /** True once the repeat has been recognised and the new text can flow. */
  private open = false;
  /** Where in the prior answer the model is replaying it, or -1 when it is not. */
  private replayAt = -1;

  /**
   * @param full   the whole answer that was written before this continuation.
   * @param seam   the tail of that answer, used to find an overlap at the seam.
   */
  constructor(private readonly full: () => string, private readonly seam: () => string) {}

  /** Feeds a chunk of the continuation and returns the text that is genuinely new. */
  push(chunk: string): { text: string; overlap: number } {
    if (this.open) return { text: chunk, overlap: 0 };
    // The model is replaying the answer from its beginning: the repeated characters are
    // dropped one by one, until the model writes something that is not in the answer.
    if (this.replayAt >= 0) {
      const prior = this.full();
      const cmp = prior.slice(this.replayAt, this.replayAt + chunk.length);
      const n = commonPrefix(chunk, cmp);
      this.replayAt += n;
      if (n === chunk.length) return { text: "", overlap: n };
      this.open = true;
      this.replayAt = -1;
      return { text: chunk.slice(n), overlap: n };
    }
    this.held += chunk;
    // A little text is held back, so a repeat is recognised before the user ever sees it.
    if (this.held.length < DEDUPE_HOLD) return { text: "", overlap: 0 };
    return this.decide();
  }

  /**
   * Ends the continuation.
   *
   * Whatever is still held back is released: a continuation too short to judge is the
   * model's own text, and the user must not wait for text that may never come.
   */
  finish(): { text: string; overlap: number } {
    if (this.open) return { text: "", overlap: 0 };
    const held = this.held;
    this.held = "";
    if (!held) return { text: "", overlap: 0 };
    const stripped = stripRepeatedPrefix(held, this.seam());
    this.open = true;
    return stripped;
  }

  /** Decides what the held-back text is: a repeat of the answer, or the model's own text. */
  private decide(): { text: string; overlap: number } {
    const held = this.held;
    this.held = "";
    const prior = this.full();
    // The model started the answer again. The repeat is dropped as it arrives.
    if (prior.length > held.length && held.length >= 12 && prior.startsWith(held)) {
      this.replayAt = held.length;
      return { text: "", overlap: held.length };
    }
    // The model continued at the seam: the overlap there is dropped.
    const stripped = stripRepeatedPrefix(held, this.seam());
    this.open = true;
    return stripped;
  }
}

/**
 * Assumed context window for models whose real limit is not in the catalogue.
 *
 * This is not a limit on the conversation – it is only the point at which the context is
 * condensed early, so a model that turns out to have a smaller window is still handled. The
 * context itself is never capped: a task can be as long as it takes.
 */
const DEFAULT_CONTEXT_ASSUMPTION = 65_536;

/**
 * How many times the conversation is condensed before the oldest messages are simply dropped.
 *
 * There is no hard limit: each condensation makes the context smaller, so the work always
 * continues. The counter only exists so the loop cannot spin forever on a provider that
 * rejects every request for being too long.
 */
const MAX_COMPACTIONS = 100;

/**
 * Yields the events of a provider stream until the turn's budget is spent.
 *
 * A stream that has gone quiet never produces the next event, so a check made between events
 * is not enough: the wait itself has to end when the budget does.
 */
async function* withDeadline<T>(source: AsyncIterable<T>, deadline: Promise<null> | null, onStop: () => void): AsyncGenerator<T> {
  const it = source[Symbol.asyncIterator]();
  for (;;) {
    const step = deadline ? await Promise.race([it.next(), deadline]) : await it.next();
    if (step === null) {
      onStop();
      return;
    }
    if (step.done) return;
    yield step.value;
  }
}

/**
 * Find the longest suffix of `prev` that is also a prefix of `buf`.
 * Returns the part of `buf` that is genuinely new.
 */
function stripRepeatedPrefix(buf: string, prev: string): { text: string; overlap: number } {
  // The whole continuation is a verbatim copy of what we already have – the model restarted
  // the answer from the top, so none of it is new.
  if (buf.length >= 12 && prev.endsWith(buf)) return { text: "", overlap: buf.length };
  // A longer chunk that appears somewhere in the recent text is a repeat as well.
  if (buf.length >= 40 && prev.includes(buf)) return { text: "", overlap: buf.length };
  // Otherwise look for the longest partial overlap at the seam.
  const max = Math.min(buf.length, prev.length, DEDUPE_WINDOW);
  for (let n = max; n >= 12; n--) {
    if (prev.slice(-n) === buf.slice(0, n)) return { text: buf.slice(n), overlap: n };
  }
  return { text: buf, overlap: 0 };
}

/**
 * The files that already exist in the folder the agent is working in.
 *
 * The agent is told this before it starts, because a model that cannot see the folder tends
 * to create a second copy of the project instead of continuing the first one.
 */
async function listWorkingFiles(key: string, kind: "local" | "session" | "project"): Promise<string[]> {
  if (kind === "local" || !key) return [];
  try {
    const { getStore } = await import("./ws-store");
    const entries = await getStore().list(key);
    return entries
      .filter((e) => !e.isDir)
      .map((e) => e.path)
      .slice(0, 120);
  } catch {
    return [];
  }
}

export async function* converse(req: ChatReq, signal?: AbortSignal): AsyncGenerator<Ev> {
  const started = Date.now();
  const st = await getSettings();
  const mode = req.mode ?? {};
  const agent = !!mode.agent;
  const pending: Ev[] = [];
  const emit = (e: Ev) => void pending.push(e);
  const flush = function* () {
    while (pending.length) yield pending.shift()!;
  };

  const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
  const hasImages = req.messages.some((m) => m.attachments?.some((a) => a.kind === "image" && a.dataUrl));
  const needs: Needs = { vision: hasImages, tools: agent };
  // `needs.tools` is raised later if MCP servers contribute tools.

  let sysParts = [BASE_PROMPT, `Current date: ${new Date().toUTCString()}.`];
  if (st.systemPrompt) sysParts.push(st.systemPrompt);
  if (req.options?.systemPrompt) sysParts.push(req.options.systemPrompt);
  if (req.options?.language && req.options.language !== "auto") sysParts.push(`Reply in ${req.options.language} unless the user asks otherwise.`);
  else sysParts.push("Reply in the same language the user writes in.");
  const thinkingOn = mode.thinking || st.thinkingMode;
  if (thinkingOn) sysParts.push("Thinking mode is ON: before answering, reason carefully and deeply step by step inside <think>...</think> tags (verify facts, consider edge cases, plan structure), then give the final answer after the closing tag.");

  let skills: Skill[] = [];
  let allowed = new Set<string>();

  /* ---------------------------------------------------------------- */
  /*  The memory of the conversation                                     */
  /* ---------------------------------------------------------------- */
  // A long task spans many requests. The model has to be told what it already did, or it
  // begins again from the top – which is what "press Continue and it starts over" looked
  // like. The memory is kept next to the workspace, so it survives a reload, a new device and
  // a request that timed out half way through.
  const stored = req.sessionId ? await loadAgentSession(req.sessionId) : null;
  const epoch = req.epoch ?? 0;
  const restoredPlan: AgentPlan[] = stored?.plan ?? [];
  const restoredTodos: AgentTodo[] = stored?.todos ?? [];
  const boundProjectId = stored?.projectId ?? "";

  // The chat session owns a workspace directory of its own. Every file the agent writes and
  // every command it runs happens inside it.
  let sessionRoot: string | undefined;
  if (req.sessionId) {
    try {
      const { sessionRoot: rootFor } = await import("./session-workspace");
      sessionRoot = rootFor(req.sessionId);
    } catch {
      sessionRoot = undefined;
    }
  }

  // The agent may be pointed at a folder on the real machine instead of the chat sandbox.
  // This is opt-in in Settings and only ever unlocks a single directory.
  const local = localAccess(st);
  const localRoot = local.enabled ? local.root : undefined;

  // Where the agent works. A conversation that has been bound to a project works inside that
  // project – one folder, one set of files, no second copy of the same work.
  let workRoot = localRoot ?? sessionRoot;
  let workKind: "local" | "session" | "project" = localRoot ? "local" : "session";
  let workKey = localRoot ? "" : req.sessionId ? `session:${req.sessionId.replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
  let workFolder = req.sessionId ? "working folder" : "working folder";
  if (!localRoot && boundProjectId) {
    try {
      const { getProject, projectKey } = await import("./projects");
      const p = await getProject(boundProjectId);
      if (p) {
        workKind = "project";
        workKey = projectKey(p.id, p.kind);
        // A project that lives in the database has no directory on disk, but the agent still
        // needs to know where it is working – the folder the workspace would use.
        workRoot = p.path || (await import("./ws-store")).fsDirFor(workKey);
        workFolder = p.name;
      }
    } catch {
      /* fall back to the chat sandbox */
    }
  }

  if (agent) {
    const a = await agentSystemPrompt(st, workRoot);
    skills = a.skills;
    sysParts.push(a.prompt);
    allowed = allowedTools({ shellEnabled: st.shellEnabled, networkEnabled: st.networkEnabled });
    if (!st.subAgentsEnabled) allowed.delete("spawn_agent");
    if (localRoot) {
      sysParts.push(
        `# Local environment\nYou are working directly in a folder on this machine.\n${localRoot}\n` +
          `- Paths are resolved inside that folder; absolute paths outside it are rejected.\n` +
          `- Save files with write_file (paths relative to that folder) and improve existing ones with patch_file, which the user approves before anything changes.\n` +
          `- Run installs, builds and tests with run_command – the working directory is that folder.\n` +
          `- Be careful: this is real. Never delete or overwrite something you did not create in this session.`,
      );
    } else if (workRoot) {
      // Tell the agent exactly what is already there. Without this it creates a second folder
      // for the same project and the user ends up with two half-built copies of one thing.
      const existing = await listWorkingFiles(workKey, workKind);
      const tree = existing.length ? existing.map((f) => `  - ${f}`).join("\n") : "  (the folder is empty – you create the first file)";
      sysParts.push(
        `# Your workspace\nYou are working in one folder, and every path you use is relative to it.\n${workRoot}\n` +
          `Files that already exist in it:\n${tree}\n` +
          `- Save every new file with write_file, using a path relative to this folder.\n` +
          `- If a file already exists, improve it with patch_file – it proposes a diff and the user approves it. Never silently rewrite it with write_file.\n` +
          `- Keep one project in one folder: do NOT create a second top-level folder for work that already exists here. Put the entry page (index.html) at the root of this folder unless the project clearly uses a src/ layout.\n` +
          `- Run installs, builds and tests with run_command – the working directory is already this folder.\n` +
          `- When the build is green, tell the user which files were produced and what command reproduces it.`,
      );
    }
    if (boundProjectId) {
      sysParts.push(`# This conversation is bound to a project\nThe files you create belong to the project "${workFolder}". They stay there when the conversation is closed or continued later, so keep working in the same place.`);
    }
    if (restoredPlan.length || restoredTodos.length) {
      const planText = restoredPlan.map((p) => `- [${p.status}] ${p.text}`).join("\n");
      const todoText = restoredTodos.map((t) => `- [${t.status}] #${t.id} ${t.text}`).join("\n");
      sysParts.push(
        `# Where you left off\nThis task was already in progress. Here is its state – continue from it, do not start over.\n` +
          (planText ? `Plan:\n${planText}\n` : "") +
          (todoText ? `Todo list:\n${todoText}\n` : "") +
          (stored?.goal ? `Goal: ${stored.goal}\n` : ""),
      );
    }
    // Suggest the most relevant skills for this particular request so the model does not have to
    // guess which of the 17 skills applies.
    const ranked = rankSkills(skills, lastUser?.content ?? "", 4);
    if (ranked.length) {
      sysParts.push(
        `# Skills likely relevant to this request\n${ranked.map((r) => `- ${r.skill.name}: ${r.skill.description}`).join("\n")}\nLoad one with load_skill before starting the task it covers.`,
      );
    }
    if (st.verifyBeforeFinal) {
      sysParts.push(`# Verification requirement\nBefore your final answer, you MUST prove the task is complete: run the build/tests, list the produced files, or call the evaluate tool with the acceptance criterion. Never claim something works that you did not run.`);
    }
  }

  if (mode.web && lastUser) {
    const q = lastUser.content.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim().slice(0, 250);
    if (q) {
      yield { t: "step", id: "web", label: "Searching the web", detail: q, status: "running" };
      try {
        const r = await webSearch(q, st, 8);
        const pages = await Promise.all(r.results.slice(0, 3).map((x) => fetchUrl(x.url, 5000).then((p) => p.text, () => "")));
        yield { t: "sources", items: r.results.map((x) => ({ title: x.title, url: x.url })) };
        sysParts.push(
          `# Live web results (engine: ${r.engine}) for "${q}"\nUse them to answer accurately and cite sources inline as [n]. If they are insufficient, say so.\n` +
            r.results.map((x, i) => `[${i + 1}] ${x.title}\nURL: ${x.url}\nSnippet: ${x.snippet}${pages[i] ? `\nPage excerpt: ${pages[i].slice(0, 3500)}` : ""}`).join("\n\n"),
        );
        yield { t: "step", id: "web", label: "Searched the web", detail: `${r.results.length} results via ${r.engine}`, status: "done" };
      } catch (e) {
        yield { t: "step", id: "web", label: "Web search failed", detail: (e as Error).message, status: "error" };
        await addLog("error", "web-search", (e as Error).message, { query: q });
      }
    }
  }

  let textMode = false;
  // External MCP tools are appended to the built-in tool belt, namespaced so they can never
  // collide with a built-in tool name. They are available in the Playground as well as in
  // Agent mode – a user only has to tick a server on and the tool becomes usable.
  const mcpConfigs = ((st.mcpServers ?? []) as McpServerConfig[]).filter((c) => c.enabled);
  if (mcpConfigs.length) {
    // A serverless deployment cannot keep an MCP server alive between requests, so
    // connecting eagerly would cost the whole start-up budget of every turn and buy
    // nothing. There the cached tool list is used, and the server is contacted the moment a
    // tool is actually called. A self-hosted install keeps the connection and pays nothing.
    const serverless = await (async () => {
      try {
        const { IS_SERVERLESS } = await import("./ws-store");
        return IS_SERVERLESS;
      } catch {
        return false;
      }
    })();
    if (!serverless) {
      try {
        await ensureConnected(mcpConfigs, 8000);
      } catch {
        /* a broken MCP server must never break the chat */
      }
    }
  }
  const mcpTools = await listMcpTools(mcpConfigs);
  if (mcpTools.length) {
    yield { t: "notice", level: "info", message: `${mcpTools.length} MCP tool${mcpTools.length === 1 ? "" : "s"} available from ${new Set(mcpTools.map((m) => m.cfg.name)).size} server(s).`, transient: true };
  }
  const mcpDefs = mcpTools.map((m) => ({
    type: "function" as const,
    function: {
      name: m.qualified,
      description: `${m.tool.name} (MCP server: ${m.cfg.name}) — ${m.tool.description}`,
      parameters: m.tool.inputSchema ?? { type: "object", properties: {} },
    },
  }));
  // In agent mode the full built-in belt is available; outside it only MCP tools are offered
  // so the Playground can use them without switching the agent on.
  const toolDefs = agent ? [...toolDefsFor(allowed), ...mcpDefs] : mcpDefs;
  // MCP tools make the turn tool-capable even outside agent mode, so the router has to pick a
  // model that can actually call them.
  if (mcpTools.length) needs.tools = true;
  if (mcpTools.length) {
    sysParts.push(
      `# Tools available to you\nThese MCP tools are live and you may call them directly:\n${mcpTools.map((m) => `- ${m.qualified}: ${m.tool.description || m.tool.name}`).join("\n")}\nUse them when they make the answer more accurate or complete, then answer the user normally.`,
    );
  }
  let plan: { text: string; status: string }[] = restoredPlan;
  let goal = stored?.goal ?? "";

  /**
   * The state of the task, pinned to the system prompt.
   *
   * The conversation can be condensed – this block cannot, so the goal, the plan and the todo
   * list survive every compaction and every continuation. It is what tells the model that the
   * task is already half done.
   */
  const stateBlock = () => {
    if (!agent) return "";
    const bits: string[] = [];
    if (goal) bits.push(`Goal: ${goal}`);
    if (plan.length) bits.push("Plan:" + NL + plan.map((p) => `- [${p.status}] ${p.text}`).join(NL));
    if (todos.length) bits.push("Todo list:" + NL + todos.map((t) => `- [${t.status}] (#${t.id}) ${t.text}`).join(NL));
    if (!bits.length) return "";
    return `# Current task state${NL}This task is in progress. Carry on from this state – do not restart it.${NL}${bits.join(NL)}${NL}`;
  };
  let lastLabel: ReturnType<typeof targetLabel> | null = null;
  let ctxLimit = 0;
  let lastModel = "";
  const todos: { id: number; text: string; status: string; notes?: string }[] = [...restoredTodos];

  const buildSystem = () => ({
    role: "system",
    content: sysParts.join("\n\n") + stateBlock() + (agent && textMode ? toolsAsText(toolDefs.map((d) => ({ name: d.function.name, description: d.function.description, parameters: d.function.parameters }))) : ""),
  });
  /* ---------------------------------------------------------------- */
  /*  The conversation the model actually sees                            */
  /* ---------------------------------------------------------------- */
  // The client keeps the visible conversation; the server keeps the full tool transcript.
  // On a follow-up turn only the newest message is new – everything before it was already
  // processed, and replaying it would make the model redo work it has already done.
  const convo = toOA(req.messages);
  let msgs: OAMsg[] = [buildSystem(), ...convo];

  // The tail of the answer, when this segment continues one.
  //
  // A job's answer can be very long, so only its tail is carried into the next segment. The
  // whole answer stays in the job's event log, where it is kept in full and saved at the end.
  const carry = (req.carryText ?? "").trim();
  /**
   * The tail of the answer that is carried in the context of the next request.
   *
   * In a job it is *replaced* on every request, never added to. The context of a segment is
   * therefore the same size however long the answer gets, which is what lets a task run for
   * as long as it takes.
   */
  let carryTail = carry;
  /** The instruction that goes with the tail. */
  let carryInstruction = "";

  /**
   * The messages the provider is actually asked.
   *
   * In a job the carried tail is added here, at the very last moment, so it is never part of
   * the memory of the conversation, never condensed by accident and never kept anywhere.
   */
  const context = (): OAMsg[] => {
    if (!req.job) return msgs;
    const out: OAMsg[] = msgs.slice();
    if (carryTail.trim()) out.push({ role: "assistant", content: carryTail });
    if (carryInstruction) out.push({ role: "user", content: carryInstruction });
    return out;
  };

  /** Adds messages to the context of the conversation. */
  const pushContext = (...items: OAMsg[]) => {
    msgs.push(...items);
  };

  // The memory block runs for every mode that has a session. In agent mode it carries the
  // tool transcript; in a plain chat it carries the answers, so a cut-off reply can be
  // continued from the exact character it stopped at.
  /** The tail of the previous answer, when this turn continues one. */
  let resumedTail = "";
  // A turn that continues another one is told where to pick up, and gets the text that has
  // already been written, so a model that restarts from the top is caught and the duplicate is
  // dropped. A job segment carries the whole answer; a plain Continue carries its tail.
  const resumeInstruction = req.resume || req.priorText
    ? RESUME_INSTRUCTION
    : "";
  if (req.job) {
    // A job keeps its own memory: the task, the work that was done and the tail of the
    // answer. The whole answer is not part of it – it is kept by the job, event by event –
    // so the context of a segment is the same size however long the task runs.
    const mem = (stored?.transcript ?? []) as OAMsg[];
    msgs = [buildSystem(), ...(mem.length ? mem : (convo as OAMsg[]))];
    carryInstruction = resumeInstruction;
    // The plan and the todo list are part of the task, not of the message flow, so they are
    // restored and shown to the user straight away.
    if (restoredPlan.length && agent) yield { t: "plan", items: restoredPlan };
    if (restoredTodos.length && agent) yield { t: "todos", items: restoredTodos };
    if (stored?.goal && agent) yield { t: "goal", text: stored.goal };
  } else if (req.sessionId) {
    const merged = mergeTranscript(stored?.transcript ?? [], req.messages, epoch, stored?.epoch ?? -1);
    // What the previous answer already said, so a restart can be caught and dropped before
    // the user ever sees it twice.
    for (let i = (merged.base.length || 0) - 1; i >= 0; i--) {
      const m = merged.base[i];
      if (m.role === "assistant" && typeof m.content === "string" && m.content.trim()) {
        resumedTail = m.content;
        break;
      }
    }
    if (merged.reset) {
      // The conversation was edited or regenerated – the old memory no longer describes it.
      msgs = [buildSystem(), ...convo];
      // The old checklist belongs to a conversation that no longer exists. Starting it again
      // would show the user items that have nothing to do with their new request.
      plan = [];
      todos.length = 0;
      goal = "";
      msgs[0] = buildSystem();
    } else if (merged.base.length || merged.added.length) {
      // Continue from the stored transcript, then add what is new. The stored transcript
      // holds every tool call the agent already made, so it knows what it has done.
      msgs = [buildSystem(), ...(merged.base as OAMsg[]), ...(merged.added as OAMsg[])];
      // The carried tail goes after the transcript, so it is the newest thing the model has
      // read and the answer continues from exactly there.
      if (carry) msgs.push({ role: "assistant", content: carry });
    }
    if (resumeInstruction) msgs.push({ role: "user", content: resumeInstruction });
    // The plan and the todo list are part of the task, not of the message flow, so they are
    // restored and shown to the user straight away.
    if (!merged.reset) {
      if (restoredPlan.length && agent) yield { t: "plan", items: restoredPlan };
      if (restoredTodos.length && agent) yield { t: "todos", items: restoredTodos };
      if (stored?.goal && agent) yield { t: "goal", text: stored.goal };
    }
  } else if (resumeInstruction) {
    // No session memory, but the turn continues one: the text so far is the last message, so
    // the instruction is added to it.
    msgs.push({ role: "user", content: resumeInstruction });
  }

  // Outside agent mode the loop is only allowed a handful of MCP round-trips, which is enough
  // for a tool call followed by the final answer.
  const maxSteps = agent ? Math.max(1, req.options?.maxSteps ?? st.agentMaxSteps) : Math.max(1, mcpTools.length ? 16 : 1);
  let steps = 0;
  let conts = 0;
  let compactions = 0;
  let empty = 0;
  /** How many times the engine has asked for a final answer after the step budget ran out. */
  let finalTurns = 0;
  let lastKey = "";
  let finishReason = "stop";
  let usageIn = 0;
  let usageOut = 0;
  let outChars = 0;
  /**
   * The text of the answer as far as this turn knows it.
   *
   * It is used to recognise a repeat: a model that restarts the answer from the top is
   * caught before the user ever sees the same text twice. Only the tail of it is kept, so
   * the memory of a turn stays a fixed size however long the answer gets.
   */
  const prior = (req.priorText ?? resumedTail).trim() ? (req.priorText ?? resumedTail) : "";
  let carried = prior.slice(-DEDUPE_WINDOW * 2);
  /**
   * The text this turn has written so far.
   *
   * It is kept so a model that restarts the answer from the top of what it wrote a moment
   * ago can be caught: the repeat is compared against the whole answer, not only against
   * the part that came before the turn.
   */
  let segmentText = "";
  /** Adds the text of a turn to the answer, keeping only the tail of it. */
  const carryMore = (text: string) => {
    carried = (carried + text).slice(-DEDUPE_WINDOW * 2);
  };

  /* ---------------------------------------------------------------- */
  /*  The time this turn has                                             */
  /* ---------------------------------------------------------------- */
  // A serverless function is killed at maxDuration, in the middle of whatever it is doing.
  // Anything written after the kill is lost, and the user sees a dead stream. Instead the turn
  // watches its own clock and *finishes* just before the wall: the partial answer is stored,
  // the client is told to continue, and the next request picks the task up from that point.
  const serverlessHost = await (async () => {
    try {
      const { IS_SERVERLESS } = await import("./ws-store");
      return IS_SERVERLESS;
    } catch {
      return false;
    }
  })();
  // An explicit budget wins, so a self-hosted install can limit its turns too – and so the
  // wrapping-up path can be tested anywhere. Otherwise only a serverless host needs one,
  // because there the platform kills the function at maxDuration with no warning.
  const envBudget = Number(process.env.AETHRYN_TURN_BUDGET_MS) || 0;
  // The budget sits well under the 60 seconds a serverless function is given. The rest is
  // room for the last events to be written and for the answer to be saved, so a segment
  // always ends by itself instead of being killed half way.
  const TIME_BUDGET = envBudget ? Math.max(5_000, envBudget) : serverlessHost ? 45_000 : 0;
  // The budget as a signal: it fires the moment the time is spent, even while the provider is
  // silent, so the turn can finish cleanly instead of waiting for the next event.
  const budgetSignal = TIME_BUDGET > 0 ? AbortSignal.timeout(Math.max(1, TIME_BUDGET - (Date.now() - started))) : undefined;
  const outOfTime = () => !!budgetSignal && (budgetSignal.aborted || Date.now() - started > TIME_BUDGET);
  const budgetReached = budgetSignal
    ? new Promise<null>((resolve) => {
        if (budgetSignal.aborted) resolve(null);
        else budgetSignal.addEventListener("abort", () => resolve(null), { once: true });
      })
    : null;
  // What a provider call may use: the caller's cancel and the budget, whichever comes first.
  const providerSignal = budgetSignal ? (signal ? AbortSignal.any([signal, budgetSignal]) : budgetSignal) : signal;

  /* ---------------------------------------------------------------- */
  /*  Keeping the memory of the task                                     */
  /* ---------------------------------------------------------------- */
  // The memory is written after every step, not only at the end. A long task that is cut off
  // by a timeout, a reload or a closed tab then resumes from the last completed step rather
  // than from nothing.
  const persist = async () => {
    // Every mode keeps a memory, not only the agent. A long answer that is cut off in a plain
    // chat has to be resumable too – "press Continue and it starts over" was exactly that.
    if (!req.sessionId) return;
    await saveAgentSession({
      id: req.sessionId,
      epoch,
      transcript: boundTranscript(msgs, !!req.job),
      plan,
      todos,
      goal,
      projectId: boundProjectId,
      steps,
      compactions,
      continuations: conts,
      workspace: workFolder,
    });
  };

  /* ---------------------------------------------------------------- */
  /*  Sub-agent runner (Claude Code `Task` equivalent)                  */
  /* ---------------------------------------------------------------- */
  const runSubAgent = async (
    task: string,
    agentId: string,
    modelOverride?: string,
    maxStepsOverride?: number,
  ): Promise<{ ok: boolean; output: string }> => {
    const spec = subAgent(agentId) ?? subAgent("general")!;
    // Prefer the provider that is already working for the parent turn – it is proven to be
    // reachable and it avoids burning a second provider quota on the same free tier.
    const subModel = modelOverride || (lastLabel ? `${lastLabel.provider}::${lastLabel.model}` : req.model);
    const subAllowed = new Set(spec.tools.filter((t) => allowed.has(t) || t === "read_context" || t === "evaluate"));
    const subDefs = toolDefsFor(subAllowed);
    const limit = Math.min(maxStepsOverride ?? spec.maxSteps, 30);
    const subMsgs: OAMsg[] = [
      { role: "system", content: subAgentPrompt(spec) },
      { role: "user", content: task },
    ];
    let subText = "";
    let subTools = 0;
    const subCtx: AgentContext = {
      settings: st,
      skills,
      signal,
      emit,
      spawn: st.subAgentsEnabled ? runSubAgent : undefined,
    };
    for (let i = 0; i < limit; i++) {
      if (signal?.aborted) return { ok: false, output: "Cancelled." };
      let run;
      try {
        run = await runChat(subModel, { messages: subMsgs, ...(subDefs.length ? { tools: subDefs, tool_choice: "auto" } : {}) }, {
          stream: false,
          signal,
          needs: { tools: subDefs.length > 0 },
          source: `subagent:${spec.id}`,
          thinking: thinkingOn,
        });
      } catch (e) {
        return { ok: false, output: `Sub-agent failed: ${(e as Error).message}` };
      }
      const raw = await run.res.text();
      let j: any = {};
      try {
        j = JSON.parse(raw);
      } catch {
        return { ok: false, output: "Sub-agent returned a non-JSON response." };
      }
      const choice = j?.choices?.[0]?.message ?? {};
      subText = String(choice.content ?? "");
      const calls = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
      if (!calls.length) {
        if (!subText.trim() && i < limit - 1) {
          subMsgs.push({ role: "assistant", content: subText || "(empty)" }, { role: "user", content: "Return your final result now." });
          continue;
        }
        return { ok: true, output: subText || "(the sub-agent produced no output)" };
      }
      subTools++;
      const toolMsgs: OAMsg[] = [];
      const results: string[] = [];
      for (const c of calls) {
        let args: Record<string, unknown> = {};
        try {
          args = c.function?.arguments ? JSON.parse(c.function.arguments) : {};
        } catch {
          args = {};
        }
        const res = await executeTool(c.function?.name, args, subCtx);
        toolMsgs.push({ role: "tool", tool_call_id: c.id ?? `sub_${subTools}`, content: res.output });
        results.push(`<tool_result name="${c.function?.name}">\n${res.output}\n</tool_result>`);
      }
      subMsgs.push(
        { role: "assistant", content: subText || null, tool_calls: calls.map((c: any) => ({ id: c.id, type: "function", function: { name: c.function?.name, arguments: c.function?.arguments || "{}" } })) },
        ...toolMsgs,
      );
      if (subTools >= limit) {
        subMsgs.push({ role: "user", content: "You have used all your steps. Return your final result now." });
      }
    }
    return { ok: true, output: subText || "(the sub-agent ran out of steps)" };
  };

  const inspect = async (what: string): Promise<string> => {
    switch (what) {
      case "plan":
        return plan.length ? plan.map((p) => `[${p.status}] ${p.text}`).join("\n") : "No plan yet — call update_plan first.";
      case "files": {
        const { tree } = await import("./workspace");
        const t = tree("", 2);
        return t.map((n) => (n.type === "dir" ? `${n.name}/` : `${n.name} (${n.size}b)`)).join("\n") || "(empty workspace)";
      }
      case "processes": {
        const { bgList } = await import("./workspace");
        const ps = bgList();
        return ps.length ? ps.map((p) => `${p.id} ${p.running ? "running" : "exited"} · ${p.command}`).join("\n") : "No background processes.";
      }
      case "budget":
        return `step ${steps}/${maxSteps} · continuations ${conts}/${st.maxContinuations} · compactions ${compactions} · tools allowed: ${[...allowed].join(", ")}`;
      case "history":
        return msgs.map((m) => `${m.role}: ${typeof m.content === "string" ? m.content.slice(0, 400) : "[structured]"}`).join("\n---\n");
      default:
        return "Unknown context key. Use plan | files | processes | budget | history.";
    }
  };

  const searchConversation = (query: string): string => {
    const q = query.toLowerCase();
    const hits = msgs
      .map((m, i) => ({ i, m, text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }))
      .filter((x) => x.text.toLowerCase().includes(q));
    if (!hits.length) return "No matches in the conversation.";
    return hits.slice(-20).map((h) => `#${h.i} ${h.m.role}: ${h.text.slice(0, 500)}`).join("\n\n");
  };

  /** Set when the turn stopped because its time budget ran out, not because it was done. */
  let budgetStop = false;

  /**
   * Wrap the turn up cleanly: keep what was written, tell the client to continue.
   *
   * `partial` is the text of the turn that was still being streamed, and `pendingCalls` says
   * whether tool calls were streamed but not executed yet. A tool call in that state must not
   * enter the transcript – the model would wait for a result that never comes – so the
   * transcript stays at the last completed step, which is exactly where the next request
   * resumes.
   */
  const wrapUpForBudget = async function* (partial: string, pendingCalls: number): AsyncGenerator<Ev> {
    if (partial.trim() && pendingCalls === 0) {
      pushContext({ role: "assistant", content: partial });
      carryMore(partial);
    }
    // A job carries on by itself in the next segment, so it never asks the user to press
    // Continue. A plain turn has no other way to go on, so it says what happened.
    yield {
      t: "notice",
      level: "warn",
      message: req.job
        ? "This part of the task reached its time budget – it is saved and the task carries on automatically."
        : "This request reached its time budget – everything so far is saved. Press Continue and the task carries on from this exact point.",
    };
    yield { t: "budget", reason: "time", steps, continuations: conts };
    finishReason = "budget";
    await persist();
  };

  try {
    for (;;) {
      if (signal?.aborted) {
        finishReason = "aborted";
        break;
      }
      if (outOfTime()) {
        yield* wrapUpForBudget("", 0);
        break;
      }
      // Proactive compaction. When the catalogue does not know the model's context window we
      // still assume a conservative one, because "the request was rejected for being too long"
      // is far worse than condensing a little too early.
      const effectiveCtx = ctxLimit || DEFAULT_CONTEXT_ASSUMPTION;
      const used = estimate(context());
      if (used > effectiveCtx * 0.8) {
        yield { t: "notice", level: "info", message: "Context is close to the model limit – condensing earlier content so the task can continue…" };
        try {
          msgs = await compact(msgs, Math.floor(effectiveCtx * 0.5), req.model, signal);
        } catch {
          // The summary is written by the model itself, so it can fail when the provider is
          // down. The task must not die for that, so the oldest messages are dropped instead.
          msgs = hardTrim(msgs, Math.floor(effectiveCtx * 0.5));
        }
        compactions++;
        yield { t: "compaction", before: used, after: estimate(msgs), level: "proactive" };
        await persist();
      }
      const body: Record<string, unknown> = { messages: context() };
      if (req.options?.temperature != null) body.temperature = req.options.temperature;
      if (!textMode && toolDefs.length) {
        body.tools = toolDefs;
        body.tool_choice = "auto";
      }
      let run;
      try {
        run = await runChat(req.model, body, {
          stream: true,
          signal: providerSignal,
          needs,
          source: "playground",
          thinking: thinkingOn,
          onWait: (sec) => emit({ t: "notice", level: "warn", message: `Providers are rate-limited – waiting ${sec}s, then retrying automatically…` }),
          onFallback: (f, next) => emit({ t: "notice", level: "warn", message: `${f.providerName} · ${f.model} failed (${f.reason.slice(0, 160)})${next ? ` → trying ${next.provider.name} · ${next.modelId}` : ""}` }),
        });
      } catch (e) {
        const re = e as RouterError;
        yield* flush();
        // The provider call was cut short by the budget, not by the user or by a failure.
        if (!signal?.aborted && outOfTime()) {
          yield* wrapUpForBudget("", 0);
          break;
        }
        const f = re.failures ?? [];
        if (re.status === 413 || (f.length && f.every((x) => x.kind === "context" || x.kind === "skipped") && f.some((x) => x.kind === "context"))) {
          if (compactions < MAX_COMPACTIONS) {
            yield { t: "notice", level: "warn", message: "The conversation exceeds the context window – condensing and retrying automatically…" };
            const before = estimate(context());
            const budget = Math.max(2000, Math.floor(before * 0.5));
            try {
              msgs = await compact(msgs, budget, req.model, signal);
            } catch {
              // The summary could not be written. Dropping the oldest messages keeps the
              // request inside the window, so the task carries on instead of failing.
              msgs = hardTrim(msgs, budget);
            }
            compactions++;
            yield { t: "compaction", before, after: estimate(msgs), level: "reactive" };
            await persist();
            continue;
          }
          // The provider still says the request is too long. The oldest messages are then
          // dropped outright, so the task continues with less memory rather than failing.
          msgs = hardTrim(msgs, Math.max(2000, Math.floor(effectiveCtx * 0.25)));
          yield { t: "compaction", before: estimate(msgs), after: estimate(msgs), level: "reactive" };
          await persist();
          continue;
        }
        if (!textMode && f.some((x) => x.kind === "tools" || x.kind === "badrequest")) {
          textMode = true;
          msgs[0] = buildSystem();
          yield { t: "notice", level: "warn", message: "Selected model rejected native tool-calling – switching to the text tool protocol." };
          continue;
        }
        const reasons = f.map((x) => ({ provider: x.providerName, model: x.model, kind: x.kind, status: x.status, reason: x.reason }));
        yield { t: "error", message: re.message, reasons };
        await recordRequest({ endpoint: "playground", requestedModel: req.model, ok: false, status: re.status, error: re.message, latencyMs: Date.now() - started });
        return;
      }
      yield* flush();
      const lab = targetLabel(run.target);
      const key = lab.provider + "::" + lab.model;
      ctxLimit = run.target.row?.contextLength ?? 0;
      lastModel = lab.model;
      if (key !== lastKey) {
        lastKey = key;
        lastLabel = lab;
        yield { t: "start", ...lab, requested: req.model, via: run.plan.via };
      }

      let acc = "";
      let reason = "";
      const calls = new Map<number, { id: string; name: string; args: string }>();
      let broke = false;
      // A continuation turn is held back until it has been checked for repeats, so a model
      // that restarts the answer from the top never makes the user read it twice. Only once
      // the turn grows past the validation window is the rest streamed straight through.
      // A turn the user asked to continue is deduplicated exactly like an automatic one:
      // a model that restarts the answer from the top must never make the user read it twice.
      let contTurn = conts > 0 || !!req.resume;
      // The guard knows the whole answer that was written before this turn, so a model that
      // starts the answer again is caught however long the answer is. The text of this turn
      // counts too: a model that restarts from the top of what it wrote a moment ago is
      // caught just the same.
      const repeat = contTurn ? new RepeatGuard(() => prior + segmentText, () => carried) : null;
      let released = false;
      /** Whether the removal of the model's repeat has been reported already. */
      let repeatAnnounced = false;
      try {
        for await (const ev of withDeadline(streamEvents(run.res), budgetReached, () => {
          budgetStop = true;
        })) {
          if (ev.type === "text") {
            if (repeat && !released) {
              const kept = repeat.push(ev.d);
              if (kept.overlap >= 12 && !repeatAnnounced) {
                repeatAnnounced = true;
                yield { t: "notice", level: "info", message: `Removed ${kept.overlap} repeated characters the model re-sent while resuming.`, transient: true };
              }
              if (!kept.text) continue;
              released = true;
              acc += kept.text;
              segmentText += kept.text;
              outChars += kept.text.length;
              yield { t: "text", d: kept.text };
              continue;
            }
            acc += ev.d;
            segmentText += ev.d;
            outChars += ev.d.length;
            yield { t: "text", d: ev.d };
          } else if (ev.type === "think") {
            outChars += ev.d.length;
            yield { t: "think", d: ev.d };
          } else if (ev.type === "tool") {
            const c = calls.get(ev.index) ?? { id: "", name: "", args: "" };
            if (ev.id) c.id = ev.id;
            if (ev.name) c.name += ev.name;
            if (ev.args) c.args += ev.args;
            calls.set(ev.index, c);
          } else if (ev.type === "finish") reason = ev.reason;
          else if (ev.type === "usage") {
            usageIn += ev.prompt;
            usageOut += ev.completion;
          }
          if (signal?.aborted) break;
        }
      } catch (e) {
        if (budgetSignal?.aborted && !signal?.aborted) {
          // The budget closed the stream on purpose – that is not a failed provider.
          budgetStop = true;
        } else if (signal?.aborted) {
          finishReason = "aborted";
          break;
        } else {
          broke = true;
          await addLog("warn", "playground", `Stream interrupted on ${lab.providerName} · ${lab.model}: ${(e as Error).message}`, { provider: lab.provider, model: lab.model });
          // The provider answered with HTTP 200 but then dropped mid-stream. Treat it as a
          // real failure so the next attempt is routed to a different provider instead of
          // hammering the same broken endpoint.
          try {
            const { recordFailure } = await import("./health");
            void recordFailure(lab.provider, `Stream interrupted: ${(e as Error).message}`);
          } catch {
            /* health bookkeeping is best-effort */
          }
          yield { t: "notice", level: "warn", message: `Stream interrupted (${(e as Error).message}). Resuming from the next provider without losing the text so far…`, transient: true };
        }
      }
      // Text still held back for the de-duplication check is part of the answer; it is shown
      // and kept when the turn stops here, instead of being dropped.
      if ((budgetStop || signal?.aborted) && repeat && !released) {
        const held = repeat.finish();
        if (held.text) {
          acc += held.text;
          segmentText += held.text;
          outChars += held.text.length;
          yield { t: "text", d: held.text };
        }
      }
      if (signal?.aborted) {
        finishReason = "aborted";
        // The user stopped the turn, but what was already written is real work. Keep it, so
        // Continue resumes from here instead of writing the answer again from the top.
        if (acc.trim() && calls.size === 0) {
          pushContext({ role: "assistant", content: acc });
          carryMore(acc);
        }
        await persist();
        break;
      }
      if (budgetStop) {
        yield* wrapUpForBudget(acc, calls.size);
        break;
      }

      // Release anything still held in the continuation buffer.
      if (repeat && !released) {
        const stripped = repeat.finish();
        released = true;
        if (stripped.overlap >= 12 && !repeatAnnounced) {
          repeatAnnounced = true;
          yield { t: "notice", level: "info", message: `Removed ${stripped.overlap} repeated characters the model re-sent while resuming.`, transient: true };
        }
        if (stripped.text) {
          acc += stripped.text;
          segmentText += stripped.text;
          outChars += stripped.text.length;
          yield { t: "text", d: stripped.text };
        }
      }

      // A continuation that re-sent a whole block we already have is a loop, not progress.
      // Anything that is already in the answer is dropped so the user never sees it twice.
      if (contTurn && acc.trim().length >= 40 && carried.includes(acc.trim())) {
        yield { t: "notice", level: "warn", message: "The model repeated itself while resuming – the duplicate was discarded and the answer was left as it was." };
        acc = "";
        outChars = Math.max(0, outChars - acc.length);
        if (!req.job) yield { t: "notice", level: "warn", message: "The model stopped producing new content. Press Continue to resume from here." };
        finishReason = reason || "stop";
        break;
      }

      // text-protocol tool calls
      let textCalls: { name: string; args: Record<string, unknown> }[] = [];
      if (agent && calls.size === 0 && /<tool_call>/.test(acc)) textCalls = parseTextToolCalls(acc).calls;

      const nativeCalls = [...calls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c], i) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}` }))
        .filter((c) => c.name && (allowed.has(c.name) || c.name.startsWith("mcp__")));

      if ((agent || mcpTools.length) && (nativeCalls.length || textCalls.length)) {
        // A batch that starts now may not finish before the wall. Leaving it unexecuted is
        // safe – the transcript only gains the tool exchange once the results are in – so the
        // turn ends here and the next request redoes the step from a clean state.
        if (outOfTime()) {
          yield* wrapUpForBudget(acc, calls.size);
          break;
        }
        steps++;
        const toolMsgs: OAMsg[] = [];
        const results: string[] = [];
        const ctx: AgentContext = {
          settings: st,
          skills,
          signal,
          emit,
          onPlan: (items) => {
            plan = items;
            // The plan is part of the pinned state, so the system prompt has to be rebuilt
            // with it before the next call.
            msgs[0] = buildSystem();
          },
          goal,
          setGoal: (text: string) => {
            goal = text;
            msgs[0] = buildSystem();
          },
          spawn: st.subAgentsEnabled ? runSubAgent : undefined,
          inspect,
          searchConversation,
          todos,
          root: workRoot,
          rootKind: workKind,
          rootKey: workKey,
          sessionId: req.sessionId,
        };
        const list = nativeCalls.length
          ? nativeCalls.map((c) => ({ id: c.id, name: c.name, raw: c.args }))
          : textCalls.map((c, i) => ({ id: `tc_${steps}_${i}`, name: c.name, raw: JSON.stringify(c.args) }));

        // Split the batch into a parallel-safe group and a serial group.
        const parallelNames = new Set(list.filter((c) => TOOL_META[c.name]?.parallel).map((c) => c.id));
        const serial = list.filter((c) => !parallelNames.has(c.id));
        const parallel = list.filter((c) => parallelNames.has(c.id));

        const execOne = async (c: { id: string; name: string; raw: string }): Promise<{ c: { id: string; name: string; raw: string }; res: { ok: boolean; output: string } }> => {
          let args: Record<string, unknown> = {};
          let parseErr = "";
          try {
            args = c.raw ? JSON.parse(c.raw) : {};
          } catch {
            parseErr = reason === "length"
              ? "Tool arguments were cut off because the output limit was reached. Retry with a much smaller chunk (use append=true for files)."
              : "Tool arguments were not valid JSON.";
          }
          emit({ t: "tool", id: c.id, name: c.name, args: parseErr ? { _raw: c.raw.slice(0, 500) } : args, status: "running" });
          let res: { ok: boolean; output: string };
          if (parseErr) res = { ok: false, output: parseErr };
          else if (c.name.startsWith("mcp__")) {
            // Route an MCP-namespaced call to its server.
            const m = mcpTools.find((x) => x.qualified === c.name);
            res = m
              ? await callTool(m.cfg, m.tool.name, args)
              : { ok: false, output: `MCP tool '${c.name}' is no longer connected.` };
          } else {
            res = await executeTool(c.name, args, ctx);
          }
          emit({ t: "tool_result", id: c.id, name: c.name, ok: res.ok, output: res.output.slice(0, 6000), length: res.output.length });
          if (!res.ok) await addLog("warn", "agent", `Tool ${c.name} failed: ${res.output.slice(0, 300)}`, { args });
          return { c, res };
        };

        const executed: { c: { id: string; name: string; raw: string }; res: { ok: boolean; output: string } }[] = [];
        for (const c of serial) {
          executed.push(await execOne(c));
          yield* flush();
        }
        if (parallel.length) {
          const settled = await Promise.all(parallel.map(async (c) => await execOne(c)));
          executed.push(...settled);
          yield* flush();
        }

        for (const { c, res } of executed) {
          toolMsgs.push({ role: "tool", tool_call_id: c.id, content: res.output });
          results.push(`<tool_result name="${c.name}">\n${res.output}\n</tool_result>`);
        }
        if (nativeCalls.length) {
          pushContext({ role: "assistant", content: acc || null, tool_calls: nativeCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args || "{}" } })) }, ...toolMsgs);
        } else {
          pushContext({ role: "assistant", content: acc }, { role: "user", content: results.join("\n\n") });
        }
        // The step is done - remember it, so a task that is cut off here continues here.
        await persist();
        if (steps >= maxSteps) {
          // Outside agent mode the user expects an answer, not a step-limit error. Give the
          // model a couple of turns to deliver its final answer before giving up.
          if (!agent && finalTurns < 2) {
            finalTurns++;
            yield { t: "notice", level: "info", message: "Wrapping up – asking the model for its final answer." };
            pushContext({ role: "user", content: "You have used the tool calls you need. Give the user your final answer now, using what you learned. Do not call another tool." });
            continue;
          }
          yield {
            t: "notice",
            level: "warn",
            message: req.job
              ? `Reached the step limit (${maxSteps}) – the task carries on automatically from here.`
              : `Reached the step limit (${maxSteps}). Send "continue" to keep going.`,
          };
          finishReason = "step_limit";
          break;
        }
        continue;
      }

      // A turn is considered cut off when the provider says so, when the stream broke, or when
      // the text plainly stops mid-structure (an unterminated code fence or unbalanced
      // brackets). Free OpenAI-compatible tiers frequently close the stream without ever
      // sending a `finish_reason`, so the heuristic is what actually saves those answers.
      //
      // The heuristic is evaluated against the **whole** answer, not just this turn: a fence
      // opened in the first turn and closed in the second is complete, and treating it as
      // truncated would restart the answer forever. A job knows the whole answer, so it is
      // used as it is; a plain turn only has the tail of it, which is what it checks.
      const whole = carried + acc;
      const cutOff =
        reason === "length" ||
        broke ||
        (reason !== "tool_calls" && (req.job ? looksTruncatedAfter(acc, prior) : looksTruncated(whole)));
      if (cutOff) {
        if (conts >= st.maxContinuations) {
          // A job does not stop here: the next segment starts with a fresh count and carries
          // on from the exact character this one stopped at.
          if (req.job) {
            finishReason = reason || "length";
            break;
          }
          yield { t: "notice", level: "warn", message: "Reached the auto-continue limit. Press Continue to resume from here." };
          finishReason = reason || "length";
          break;
        }
        // A continuation that produces nothing new would loop forever.
        const produced = acc.trim().length;
        if (produced === 0) {
          if (req.job) {
            // The job's own stall guard decides whether to try again, so the turn stops here
            // and the job carries on in the next segment.
            finishReason = reason || "length";
            break;
          }
          yield { t: "notice", level: "warn", message: "The model stopped without producing any output. Press Continue to try again." };
          finishReason = reason || "stop";
          break;
        }
        conts++;
        carryMore(acc);
        yield {
          t: "notice",
          level: "info",
          message: broke
            ? `Connection dropped mid-answer – resuming exactly where it stopped (${conts})…`
            : `Output limit reached – continuing automatically (${conts})…`,
          transient: true,
        };
        // The answer so far goes into the context of the next call. In a job only its tail
        // does, and it replaces the tail that was there: the answer can be very long, and
        // the whole of it in every request would build a request no model could accept.
        if (req.job) {
          carryTail = carried.slice(-CARRY_WINDOW);
          carryInstruction = resumePrompt(carried);
        } else {
          msgs.push({ role: "assistant", content: acc || "(…)" }, { role: "user", content: resumePrompt(carried) });
        }
        continue;
      }

      if (!acc.trim() && !outChars) {
        // An empty answer from a continuation means the model has nothing left to add: the
        // task is finished. A job ends here with what it has, rather than calling it an
        // error and leaving the user with a failed turn.
        if (req.job && contTurn) {
          yield { t: "notice", level: "info", message: "The task is complete – the model had nothing more to add." };
          finishReason = reason || "stop";
          break;
        }
        if (empty++ < 2) {
          yield { t: "notice", level: "warn", message: "Model returned an empty response – retrying…" };
          continue;
        }
        yield { t: "error", message: "The model returned an empty response repeatedly.", reasons: [] };
        return;
      }
      if (agent && !acc.trim() && steps > 0) {
        pushContext({ role: "user", content: "Provide your final answer now: summarise what was done, where the files are, and how to verify." });
        if (empty++ < 3) continue;
      }

      // Optional verification pass: the agent must prove the work before finishing.
      if (agent && st.verifyBeforeFinal && steps > 0 && !textMode && !broke && reason !== "length") {
        yield { t: "step", id: "verify", label: "Verifying the result", detail: "asking an independent verifier to check the work", status: "running" };
        const v = await runSubAgent(
          `Verify the following task was completed correctly and completely.\n\nTASK:\n${lastUser?.content ?? ""}\n\nAGENT'S ANSWER:\n${acc.slice(0, 6000)}\n\nCheck the workspace and run commands if useful. Report PASS/FAIL per criterion and any concrete gaps.`,
          "verify",
        );
        yield { t: "step", id: "verify", label: v.ok ? "Verification finished" : "Verification failed", detail: v.output.slice(0, 400), status: v.ok ? "done" : "error" };
        yield { t: "verification", output: v.output.slice(0, 8000), ok: v.ok };
        if (!v.ok) {
          pushContext({ role: "user", content: `The verifier reported problems:\n${v.output}\n\nFix them, then give the final answer.` });
          if (steps < maxSteps) {
            steps++;
            continue;
          }
        }
      }

      finishReason = reason || "stop";
      carryMore(acc);
      // Keep the answer in the transcript so a continuation knows what was already said.
      pushContext({ role: "assistant", content: acc || "(no output)" });
      await persist();
      break;
    }
  } catch (e) {
    yield* flush();
    const msg = (e as Error).message;
    await addLog("error", "playground", `Conversation failed: ${msg}`, { model: req.model });
    yield { t: "error", message: msg, reasons: [] };
    return;
  }
  yield* flush();
  await persist();
  const pt = usageIn || estimate(context());
  const ct = usageOut || Math.ceil(outChars / 3.6);
  const cost = estimateCost(lastModel || req.model, pt, ct);
  await recordRequest({ endpoint: "playground", requestedModel: req.model, provider: lastLabel?.providerName, model: lastLabel?.model, ok: true, latencyMs: Date.now() - started, promptTokens: pt, completionTokens: ct });
  yield {
    t: "done",
    finish: finishReason,
    ms: Date.now() - started,
    promptTokens: pt,
    completionTokens: ct,
    cost,
    steps,
    continuations: conts,
    characters: carried.length || outChars,
    plan,
  };
}
