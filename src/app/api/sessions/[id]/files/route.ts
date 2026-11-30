import { json, bad, wrap } from "@/lib/api";
import {
  listSessionFiles,
  listPatches,
  proposePatch,
  applyPatch,
  rejectPatch,
  readSessionFile,
  saveSessionFile,
  sessionRoot,
  sessionsAreEphemeral,
} from "@/lib/session-workspace";
import { addLog } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The per-chat-session file workspace.
 *
 * GET  – list the files the session produced and any patch waiting for approval.
 * POST – read, write, propose a patch, apply it or discard it.
 */
export const GET = wrap<{ id: string }>(async (_req, { id }) => {
  try {
    return json({
      ok: true,
      session: id,
      root: sessionRoot(id),
      ephemeral: sessionsAreEphemeral(),
      files: await listSessionFiles(id),
      patches: (await listPatches(id)).map((p) => ({
        id: p.id,
        path: p.path,
        kind: p.kind,
        title: p.title,
        reason: p.reason,
        diff: p.diff,
        added: p.added,
        removed: p.removed,
        createdAt: p.createdAt,
        status: p.status,
      })),
    });
  } catch (e) {
    return bad((e as Error).message);
  }
});

export const POST = wrap<{ id: string }>(async (req, { id }) => {
  const b = await req.json();
  try {
    switch (b.action) {
      case "read": {
        const r = await readSessionFile(id, String(b.path ?? ""));
        return json({ ok: true, path: b.path, ...r });
      }

      case "write": {
        const size = await saveSessionFile(id, String(b.path ?? ""), String(b.content ?? ""), !!b.append);
        return json({ ok: true, path: b.path, size });
      }

      case "propose": {
        const edits = Array.isArray(b.edits)
          ? b.edits.map((e: any) => ({ find: String(e.find ?? ""), replace: String(e.replace ?? ""), all: !!e.all }))
          : undefined;
        const { patch } = await proposePatch(id, {
          path: String(b.path ?? ""),
          reason: b.reason ? String(b.reason) : "",
          edits,
          diff: typeof b.diff === "string" ? b.diff : undefined,
          content: typeof b.content === "string" ? b.content : undefined,
          kind: b.kind === "delete" ? "delete" : b.kind === "create" ? "create" : undefined,
        });
        await addLog("info", "workspace", `Patch proposed for ${patch.path} (+${patch.added}/-${patch.removed}).`);
        return json({
          ok: true,
          patch: {
            id: patch.id,
            path: patch.path,
            kind: patch.kind,
            title: patch.title,
            reason: patch.reason,
            diff: patch.diff,
            added: patch.added,
            removed: patch.removed,
            createdAt: patch.createdAt,
            status: patch.status,
          },
        });
      }

      case "apply": {
        const r = await applyPatch(id, String(b.id ?? ""));
        if (r.ok) await addLog("success", "workspace", r.message);
        return json(r);
      }

      case "reject": {
        const r = await rejectPatch(id, String(b.id ?? ""));
        await addLog("info", "workspace", r.message);
        return json(r);
      }

      default:
        return bad("Unknown action.");
    }
  } catch (e) {
    return bad((e as Error).message);
  }
});
