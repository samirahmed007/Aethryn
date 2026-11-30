import fs from "node:fs";
import path from "node:path";
import { bad, json, wrap } from "@/lib/api";
import { runCommand, zipBuffer, mimeFor } from "@/lib/workspace";
import { getProject, projectDir } from "@/lib/projects";
import { sessionRoot } from "@/lib/session-workspace";
import { buildStaticBundle, findEntry } from "@/lib/bundle";
import { runInRootKind } from "@/lib/workspace";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Publishing.
 *
 * A project the agent built can be taken live. Four routes are supported, and the interface
 * is honest about which ones are ready: the publishing tools have to be installed and signed
 * in on this machine.
 *
 *   static   a single self-contained HTML file – always works, needs nothing
 *   vercel   `vercel --prod`                          (needs `vercel login`)
 *   netlify  `netlify deploy --prod`                   (needs `netlify login`)
 *   surge    `surge`                                   (needs `surge login`)
 */

type Target = "static" | "vercel" | "netlify" | "surge" | "github";

export const TARGETS: {
  id: Target;
  label: string;
  hint: string;
  needsCli: string;
}[] = [
  { id: "static", label: "Static bundle", hint: "One self-contained HTML file that opens anywhere.", needsCli: "" },
  { id: "vercel", label: "Vercel", hint: "Deploys to a vercel.app address.", needsCli: "vercel" },
  { id: "netlify", label: "Netlify", hint: "Deploys to a netlify.app address.", needsCli: "netlify" },
  { id: "surge", label: "Surge", hint: "Fast static hosting, needs a surge.sh domain.", needsCli: "surge" },
  { id: "github", label: "GitHub Pages", hint: "Pushes a branch and enables Pages.", needsCli: "git" },
];

/** Which publishing tools are actually available on this machine. */
export async function detectTargets(): Promise<Record<Target, boolean>> {
  const out = {} as Record<Target, boolean>;
  const probe = async (cmd: string) => {
    try {
      const r = await runCommand(process.platform === "win32" ? `where ${cmd}` : `command -v ${cmd}`, { timeoutSec: 8 });
      return r.code === 0 && r.output.trim().length > 0;
    } catch {
      return false;
    }
  };
  out.static = true;
  out.vercel = await probe("vercel");
  out.netlify = await probe("netlify");
  out.surge = await probe("surge");
  out.github = await probe("git");
  return out;
}

function resolveRoot(kind: string, id: string): string | null {
  if (!id) return null;
  if (kind === "session") {
    try {
      return sessionRoot(id);
    } catch {
      return null;
    }
  }
  const p = getProject(id);
  return p ? projectDir(p.id, p.kind) : null;
}

/** Pull the deployed address out of whatever the CLI printed. */
function extractUrl(output: string): string | undefined {
  const patterns = [
    /https?:\/\/[^\s"']+\.vercel\.app/i,
    /https?:\/\/[^\s"']+\.netlify\.app/i,
    /https?:\/\/[^\s"']+\.surge\.sh/i,
    /https?:\/\/[^\s"']+\.github\.io/i,
    /https?:\/\/[^\s"']+/i,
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
  const root = resolveRoot(kind, id);
  if (!root) return bad("That folder no longer exists.");
  if (!TARGETS.some((t) => t.id === target)) return bad("Unknown publishing target.");

  // ---- static bundle: always available --------------------------------------------
  if (target === "static") {
    let bundled: { html: string; entry: string; assets: string[] };
    try {
      bundled = await runInRootKind(root, "project", async () => buildStaticBundle(root));
    } catch (e) {
      return bad((e as Error).message);
    }
    const outPath = path.join(root, "index.html");
    fs.writeFileSync(outPath, bundled.html);
    const zip = await runInRootKind(root, "project", () => zipBuffer(["index.html"]));
    return json({
      ok: true,
      target,
      url: null,
      message: `Bundled into one self-contained HTML file (${(bundled.html.length / 1024).toFixed(1)} kB). It opens straight from disk – no server needed.`,
      file: "index.html",
      size: bundled.html.length,
      assets: bundled.assets,
      download: `/api/workspace/download?path=index.html&root=project:${encodeURIComponent(id)}`,
      zip: `/api/workspace/download?path=index.html&root=project:${encodeURIComponent(id)}&zip=1`,
      zipBytes: zip.length,
    });
  }

  // ---- command line deployments ---------------------------------------------------
  const available = await detectTargets();
  if (!available[target]) {
    return bad(
      `The '${target}' command is not installed on this machine. Install it and sign in, then publish again – the static bundle option always works.`,
    );
  }

  const dir = target === "github" ? path.join(root, "..") : root;
  const commands: Record<string, string> = {
    vercel: "vercel --prod --yes",
    netlify: "netlify deploy --prod --dir=. --message=\"Aethryn publish\"",
    surge: `surge ./ ${String(b.domain ?? "").trim() || "aethryn-" + Date.now().toString(36) + ".surge.sh"}`,
    github: "git add -A && git commit -m \"Aethryn publish\" && git push",
  };

  const cmd = commands[target];
  const r = await runInRootKind(dir, "project", () =>
    runCommand(cmd, { timeoutSec: 55, cwd: target === "github" ? root : "" }),
  );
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
          ? `Published. The live address is in the output below.`
          : "Published."
        : `The '${target}' command failed. Its output is below.`,
  });
});
