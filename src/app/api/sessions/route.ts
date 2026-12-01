import { json, wrap } from "@/lib/api";
import { getStore, listRootsOfKind } from "@/lib/ws-store";

export const dynamic = "force-dynamic";

/**
 * The conversations that have files.
 *
 * A conversation owns a workspace of its own, and in a plain chat the code an answer produced
 * is filed there under a folder named after the chat. This endpoint lists those workspaces so
 * the Workspace page can show them next to the named projects.
 */
export const GET = wrap(async () => {
  const roots = await listRootsOfKind("session");
  const store = getStore();
  const sessions = [];
  for (const root of roots) {
    const entries = await store.list(root);
    const files = entries.filter((e) => !e.isDir);
    if (!files.length) continue;
    sessions.push({
      id: root.slice("session:".length),
      files: files.length,
      size: files.reduce((n, f) => n + f.size, 0),
      updatedAt: Math.max(...files.map((f) => f.mtime ?? 0)),
    });
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  return json({ sessions, ephemeral: false });
});
