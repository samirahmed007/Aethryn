import { db } from "@/db";
import { agentSessions } from "@/db/schema";
import { eq } from "drizzle-orm";

/**
 * The memory of an agent conversation.
 *
 * A long task does not fit in a single request. The model has to be told what it already did,
 * or it starts over – which is exactly what "press Continue and it begins again" looked like.
 *
 * This module stores that memory next to the workspace:
 *
 *   transcript   every message of the conversation, including the tool calls and their results
 *   plan         the visible checklist of the task
 *   todos        the structured sub-task list the agent maintains
 *   goal         what the agent is trying to achieve
 *   projectId    the project the conversation's files live in
 *   counters     how many steps, compactions and continuations the task has taken
 *
 * Storing it server-side means the memory survives a reload, a new device, a timed-out
 * request and a conversation that is continued the next day.
 */

export type AgentMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: unknown;
  tool_calls?: unknown;
  tool_call_id?: string;
};

export type AgentTodo = { id: number; text: string; status: string; notes?: string };

export type AgentPlan = { text: string; status: string };

export type AgentSession = {
  id: string;
  epoch: number;
  transcript: AgentMessage[];
  plan: AgentPlan[];
  todos: AgentTodo[];
  goal: string;
  projectId: string;
  steps: number;
  compactions: number;
  continuations: number;
  workspace: string;
};

/** The transcript is capped so a runaway task cannot fill the database. */
const MAX_TRANSCRIPT_CHARS = 1_500_000;

/** Parse a JSON column, falling back to the given default. */
function parse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function rowToSession(r: typeof agentSessions.$inferSelect): AgentSession {
  return {
    id: r.id,
    epoch: r.epoch,
    transcript: parse<AgentMessage[]>(r.transcript, []),
    plan: parse<AgentPlan[]>(r.plan, []),
    todos: parse<AgentTodo[]>(r.todos, []),
    goal: r.goal,
    projectId: r.projectId,
    steps: r.steps,
    compactions: r.compactions,
    continuations: r.continuations,
    workspace: r.workspace,
  };
}

/**
 * Read the memory of a conversation.
 *
 * A conversation that has never run returns an empty session rather than null, so callers do
 * not have to special-case a first turn.
 */
export async function loadAgentSession(id: string): Promise<AgentSession | null> {
  if (!id) return null;
  try {
    const rows = await db.select().from(agentSessions).where(eq(agentSessions.id, id)).limit(1);
    return rows[0] ? rowToSession(rows[0]) : null;
  } catch (e) {
    // A database that is not ready must not break the chat – the agent simply starts fresh.
    console.warn("[agent-session] could not read the memory:", (e as Error).message);
    return null;
  }
}

/**
 * Fits the transcript into the space the database has for it.
 *
 * The oldest messages are dropped, because the newest ones are what the work continues from.
 * The result is always valid JSON: cutting the text of the column would leave a half-written
 * document, and the whole memory would be lost when it is read back.
 */
function fitTranscript(transcript: AgentMessage[]): string {
  let out = JSON.stringify(transcript);
  if (out.length <= MAX_TRANSCRIPT_CHARS) return out;
  // Messages are dropped from the front until the rest fits.
  let list = transcript.slice();
  while (list.length > 1) {
    list = list.slice(Math.max(1, Math.ceil(list.length / 10)));
    out = JSON.stringify(list);
    if (out.length <= MAX_TRANSCRIPT_CHARS) return out;
  }
  // A single message that is too large is cut down to its newest part.
  const last = list[list.length - 1];
  if (last && typeof last.content === "string") {
    let text = last.content;
    while (text.length > 1000 && JSON.stringify([{ ...last, content: text }]).length > MAX_TRANSCRIPT_CHARS) {
      text = text.slice(Math.ceil(text.length / 2));
    }
    return JSON.stringify([{ ...last, content: text }]);
  }
  return "[]";
}

/** Write the memory of a conversation. */
export async function saveAgentSession(s: AgentSession): Promise<void> {
  if (!s.id) return;
  const transcript = fitTranscript(s.transcript);
  const values = {
    epoch: s.epoch,
    transcript,
    plan: JSON.stringify(s.plan ?? []),
    todos: JSON.stringify(s.todos ?? []),
    goal: s.goal ?? "",
    projectId: s.projectId ?? "",
    steps: s.steps ?? 0,
    compactions: s.compactions ?? 0,
    continuations: s.continuations ?? 0,
    workspace: s.workspace ?? "",
    updatedAt: new Date(),
  };
  try {
    const existing = await db.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.id, s.id)).limit(1);
    if (existing[0]) {
      await db.update(agentSessions).set(values).where(eq(agentSessions.id, s.id));
    } else {
      await db.insert(agentSessions).values({ id: s.id, ...values });
    }
  } catch (e) {
    // The conversation continues even if the memory could not be written, but a broken
    // database is worth knowing about.
    console.warn("[agent-session] could not save the memory:", (e as Error).message);
  }
}

/** Forget the memory of a conversation. */
export async function clearAgentSession(id: string): Promise<void> {
  if (!id) return;
  try {
    await db.delete(agentSessions).where(eq(agentSessions.id, id));
  } catch {
    /* nothing to do */
  }
}

/**
 * Merge the stored transcript with the messages the client sent.
 *
 * The client keeps the visible conversation; the server keeps the full tool transcript. On a
 * follow-up turn only the newest user message is new – everything before it has already been
 * processed. When the conversation was edited or regenerated the epoch changes, and the stored
 * transcript is discarded in favour of what the client sent.
 */
export function mergeTranscript(
  stored: AgentMessage[],
  incoming: { role: "user" | "assistant"; content: string; attachments?: { kind: string; text?: string; name: string; type: string; size: number; workspacePath?: string }[] }[],
  epoch: number,
  storedEpoch: number,
): { base: AgentMessage[]; added: AgentMessage[]; reset: boolean } {
  // A changed epoch means the user edited or regenerated the conversation: the old memory no
  // longer describes it, so it starts from what the client sent.
  if (storedEpoch !== epoch) {
    return { base: [], added: [], reset: true };
  }
  if (!stored.length) return { base: [], added: [], reset: false };

  // Only the messages after the last assistant turn are new.
  let lastAssistant = -1;
  for (let i = 0; i < incoming.length; i++) if (incoming[i].role === "assistant") lastAssistant = i;
  const tail = incoming.slice(lastAssistant + 1);

  // If the client sent nothing new, the conversation is a continuation of what we know.
  if (!tail.length) return { base: stored, added: [], reset: false };

  // The stored transcript already ends with the user's message – nothing to add.
  const storedLast = stored[stored.length - 1];
  const firstTail = tail[0];
  if (storedLast?.role === "user" && firstTail?.role === "user" && String(storedLast.content ?? "") === String(firstTail.content ?? "")) {
    return { base: stored, added: [], reset: false };
  }

  const added: AgentMessage[] = [];
  for (const m of tail) {
    let text = m.content;
    const atts = m.attachments ?? [];
    if (atts.length) {
      text +=
        "\n\n" +
        atts
          .map((a) =>
            a.text != null
              ? `<attachment name="${a.name}" type="${a.type || a.kind}" size="${a.size}">\n${a.text}\n</attachment>`
              : `[Attached file "${a.name}" (${a.type}, ${a.size} bytes)${a.workspacePath ? ` saved in the workspace at ${a.workspacePath}` : ""}]`,
          )
          .join("\n\n");
    }
    added.push({ role: m.role, content: text });
  }
  return { base: stored, added, reset: false };
}
