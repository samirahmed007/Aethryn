import { json, bad, wrap } from "@/lib/api";
import { loadAgentSession, clearAgentSession } from "@/lib/agent-session";

export const dynamic = "force-dynamic";

/**
 * The memory of an agent conversation.
 *
 * It holds the task, not the transcript: the goal, the plan, the todo list, the counters and
 * the project the conversation is bound to. The interface uses it to show the state of a task
 * that is still running, and the work that was already done stays in the workspace.
 */
export const GET = wrap(async (req) => {
  const u = new URL(req.url);
  const session = u.searchParams.get("session");
  if (!session) return bad("A session id is required.");
  const st = await loadAgentSession(session);
  if (!st) return json({ ok: true, found: false, epoch: 0, goal: "", plan: [], todos: [], projectId: "", steps: 0, compactions: 0, continuations: 0, transcript: [] });
  return json({
    ok: true,
    found: true,
    epoch: st.epoch,
    goal: st.goal,
    plan: st.plan,
    todos: st.todos,
    projectId: st.projectId,
    steps: st.steps,
    compactions: st.compactions,
    continuations: st.continuations,
    workspace: st.workspace,
    messages: st.transcript.length,
    transcript: st.transcript,
  });
});

/** Forget the memory of a conversation. */
export const DELETE = wrap(async (req) => {
  const u = new URL(req.url);
  const session = u.searchParams.get("session");
  if (!session) return bad("A session id is required.");
  await clearAgentSession(session);
  return json({ ok: true });
});
