import { runCommand, runInRootKind } from "@/lib/workspace";
import { getProject, projectKey } from "@/lib/projects";
import { sessionRootKey } from "@/lib/session-workspace";
import { getStore, cleanRel } from "@/lib/ws-store";
import { findEntry, inlineFromStore } from "@/lib/bundle";
import { bad, json, wrap } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Publishing.
 *
 * A project the agent built can be taken live. Five routes are supported, and the interface is
 * honest about which ones are ready: the publishing tools have to be installed and signed in
 * on this machine.
 *
 *   static   a single self-contained HTML file – always works, needs nothing
 *   vercel   `vercel --prod`                          (needs `vercel login`)
 *   netlify  `netlify deploy --prod`                   (needs `netlify login`)
 *   surge    `surge`                                   (needs `surge login`)
 *   github   push a branch and enable Pages            (needs `git`)
 */

type Target = "static" | "vercel" | "netlify" | "surge" | "github";

export const TARGETS: { id: Target; label: string; hint: string; needsCli: string }[] = [
  { id: "static", label: "Static bundle", hint: "One self-contained HTML file that opens anywhere.", needsCli: "" },
  { id: "vercel", label: "Vercel", hint: "Deploys to a vercel.app address.", needsCli: "vercel" },
  { id: "netlify", label: "Netlify", hint: "Deploys to a netlify.app address.", needsCli: "netlify" },
  { id: "surge", label: "Surge", hint: "Fast static hosting, needs a surge.sh domain.", needsCli: "surge" },
  { id: "github", label: "GitHub Pages", hint: "Pushes a branch and enables Pages.", needsCli: "git" },
];

/** Which publishing tools are actually available on this machine. */
async function detectTargets(): Promise<Record<Target, boolean>> {
  const out = { static: true } as Record<Target, boolean>;
  const probe = async (cmd: string) => {
    try {
      const r = await runCommand(process.platform === "win32" ? `where ${cmd}` : `command -v ${cmd}`, { timeoutSec: 8 });
      return r.code === 0 && r.output.trim().length > 0;
    } catch {
      return false;
    }
  };
  out.vercel = await probe("vercel");
  out.netlify = await probe("netlify");
  out.surge = await probe("surge");
  out.github = await probe("git");
  return out;
}

async function resolveRootKey(kind: string, id: string): Promise<string | null> {
  if (!id) return null;
  if (kind === "session") return sessionRootKey(id);
  const p = await getProject(id);
  return p ? projectKey(p.id, p.kind) : null;
}

/** Pull the deployed address out of whatever the CLI printed. */
function extractUrl(output: string): string | undefined {
  const patterns = [
    /https?:\/\/[^\s"']+\.vercel\.app/i,
    /https?:\/\/[^\s"']+\.netlify\.app/i,
    /https?:\/\/[^\s"']+\.surge\.sh/i,
    /https?:\/\/[^\s"']+\.github\.io/i,
  ];
  for (const re of patterns) {
    const m = output.match(re);
    if (m) return m[0].replace(/[.,)]+$/, "");
  }
  return undefined;
}

export const GET = wrap(async () => {
  return json({ targets: TARGETS, available: await detectTargets() });
});

export const POST = wrap(async (req) => {
  const b = await req.json();
  const kind = String(b.kind ?? "project");
  const id = String(b.id ?? "");
  const target = String(b.target ?? "static") as Target;
  const rootKey = await resolveRootKey(kind, id);
  if (!rootKey) return bad("That folder no longer exists.");
  if (!TARGETS.some((t) => t.id === target)) return bad("Unknown publishing target.");

  // ---- static bundle: always available --------------------------------------------
  if (target === "static") {
    const store = getStore();
    const entries = await store.list(rootKey);
    const paths = entries.filter((e) => !e.isDir).map((e) => e.path);
    const entry = findEntry(paths);
    if (!entry) return bad("No HTML entry point was found (index.html).");

    // Read the page and everything it refers to, then inline what can be inlined.
    const html = await inlineFromStore(rootKey, entry);
    await store.write(rootKey, "index.bundled.html", html);

    return json({
      ok: true,
      target,
      url: null,
      message: `Bundled into one self-contained HTML file (${(html.length / 1024).toFixed(1)} kB). It opens straight from disk – no server needed.`,
      file: "index.bundled.html",
      size: html.length,
      download: `/api/workspace/download?path=index.bundled.html&root=${kind}:${encodeURIComponent(id)}`,
    });
  }

  // ---- command line deployments ---------------------------------------------------
  // These need a real folder on disk, so they only work on a self-hosted install.
  const p = await getProject(id);
  const dir = kind === "session" ? null : p?.path;
  if (!dir) {
    return bad(
      "Publishing through a command line tool needs the project on this machine. Run Aethryn yourself (npm run build && npm start) to deploy, or use the static bundle option.",
    );
  }
  const available = await detectTargets();
  if (!available[target]) {
    return bad(
      `The '${target}' command is not installed on this machine. Install it and sign in, then publish again – the static bundle option always works.`,
    );
  }

  const commands: Record<string, string> = {
    vercel: "vercel --prod --yes",
    netlify: "netlify deploy --prod --dir=. --message=\"Aethryn publish\"",
    surge: `surge ./ ${String(b.domain ?? "").trim() || "aethryn-" + Date.now().toString(36) + ".surge.sh"}`,
    github: "git add -A && git commit -m \"Aethryn publish\" && git push",
  };

  const cmd = commands[target];
  const r = await runInRootKind(dir, "project", () => runCommand(cmd, { timeoutSec: 55, cwd: target === "github" ? "" : "" }));
  const output = r.output.slice(-8000);
  return json({
    ok: r.code === 0,
    target,
    url: extractUrl(output),
    command: cmd,
    exitCode: r.code,
    output,
    message:
      r.code === 0
        ? extractUrl(output)
          ? "Published. The live address is in the output below."
          : "Published."
        : `The '${target}' command failed. Its output is below.`,
  });
});
