import { json, bad, wrap } from "@/lib/api";
import { listProjects, createProject, saveFilesToProject, workspaceIsEphemeral } from "@/lib/projects";
import { migrateLegacyWorkspace } from "@/lib/roots";

export const dynamic = "force-dynamic";

export const GET = wrap(async (req) => {
  migrateLegacyWorkspace();
  const u = new URL(req.url);
  const kind = u.searchParams.get("kind");
  const session = u.searchParams.get("session");
  if (session) {
    const match = (await listProjects("chat")).find((p) => p.sessionId === session) ?? null;
    return json({ projects: await listProjects(), project: match, ephemeral: workspaceIsEphemeral() });
  }
  return json({ projects: await listProjects(kind === "media" ? "media" : kind === "chat" ? "chat" : undefined), ephemeral: workspaceIsEphemeral() });
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  const action = String(b.action ?? "create");

  if (action === "create") {
    const name = String(b.name ?? "").trim();
    if (!name) return bad("A project name is required.");
    return json({ project: await createProject({ name, kind: b.kind === "media" ? "media" : "manual", description: b.description }) });
  }

  if (action === "save-files") {
    const name = String(b.title ?? b.name ?? "").trim();
    if (!name) return bad("A title is required so the files can be filed under it.");
    const files = Array.isArray(b.files) ? b.files : [];
    const sessionId = b.sessionId ? String(b.sessionId) : undefined;
    // When no files are sent, the session's own workspace is filed instead – that is the
    // "keep the work the agent did" case, and it must not depend on the browser knowing
    // which files exist.
    let clean = files
      .map((f: any) => ({ path: String(f.path ?? "").trim(), content: String(f.content ?? "") }))
      .filter((f: { path: string }) => f.path && !f.path.includes(".."));
    if (!clean.length && sessionId) {
      try {
        const { getStore } = await import("@/lib/ws-store");
        const entries = await getStore().list(`session:${sessionId.replace(/[^a-zA-Z0-9_-]/g, "")}`);
        for (const e of entries) {
          if (e.isDir) continue;
          const buf = await getStore().read(`session:${sessionId.replace(/[^a-zA-Z0-9_-]/g, "")}`, e.path);
          if (!buf) continue;
          clean.push({ path: e.path, content: buf.toString("utf8") });
        }
      } catch {
        /* fall through to the usual error below */
      }
    }
    if (!clean.length) return bad("There are no files to save.");
    const { project, written, moved } = await saveFilesToProject(name, clean, {
      kind: "chat",
      sessionId,
      description: b.description ? String(b.description) : undefined,
    });
    // Bind the conversation to the project, so the agent keeps working in this one folder and
    // a continuation does not start a second copy of the same work somewhere else.
    if (sessionId) {
      try {
        const { loadAgentSession, saveAgentSession } = await import("@/lib/agent-session");
        const stored = await loadAgentSession(sessionId);
        await saveAgentSession({
          id: sessionId,
          epoch: stored?.epoch ?? 0,
          transcript: stored?.transcript ?? [],
          plan: stored?.plan ?? [],
          todos: stored?.todos ?? [],
          goal: stored?.goal ?? "",
          projectId: project.id,
          steps: stored?.steps ?? 0,
          compactions: stored?.compactions ?? 0,
          continuations: stored?.continuations ?? 0,
          workspace: project.name,
        });
      } catch {
        /* the binding is a convenience, not a requirement */
      }
    }
    return json({ project, written, moved });
  }

  return bad("Unknown action.");
});
