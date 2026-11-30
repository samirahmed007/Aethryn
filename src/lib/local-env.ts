import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Settings } from "./store";

/**
 * Local environment access.
 *
 * Aethryn normally keeps the agent inside a sandbox – a folder per chat that nothing else can
 * reach. Sometimes you want the opposite: the agent works on your actual machine, in the
 * folder you point it at, with the same tools a local coding agent has.
 *
 * This is opt-in, explicit and bounded. It only ever unlocks one directory, it is never
 * enabled by accident, and the shell tool is still governed by its own permission tier.
 */

export type LocalAccess = {
  enabled: boolean;
  /** The absolute directory the agent may work in. */
  root: string;
  /** A friendly description of the root for the interface. */
  label: string;
  /** Why it is unavailable, when it is. */
  reason?: string;
};

/** The default root offered when local access is switched on. */
export function defaultLocalRoot(): string {
  return path.resolve(process.env.AETHRYN_LOCAL_ROOT || os.homedir());
}

/**
 * Work out whether the agent may reach the local machine, and where.
 *
 * An invalid or missing root disables the feature rather than failing at the first command.
 */
export function localAccess(settings: Pick<Settings, "agentLocalAccess" | "agentLocalRoot">): LocalAccess {
  if (!settings.agentLocalAccess) {
    return { enabled: false, root: "", label: "Off" };
  }
  const raw = String(settings.agentLocalRoot || "").trim() || defaultLocalRoot();
  const root = path.resolve(raw);
  try {
    const st = fs.statSync(root);
    if (!st.isDirectory()) return { enabled: false, root, label: "Off", reason: "That path is not a folder." };
  } catch {
    return { enabled: false, root, label: "Off", reason: "That folder does not exist." };
  }
  return { enabled: true, root, label: root };
}

/**
 * Resolve a path the agent asked for against the local root.
 *
 * Absolute paths are only accepted when they sit inside the root, and relative paths are
 * resolved inside it too – the local environment is a sandbox with a different shape, not an
 * escape hatch.
 */
export function resolveInLocalRoot(rel: string, root: string): string {
  const raw = String(rel ?? "").trim();
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw.replace(/^[/\\]+/, ""));
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`Path '${rel}' is outside the folder the agent is allowed to use (${root}).`);
  }
  return abs;
}

/** A sentence for the system prompt so the model knows where it is working. */
export function describeLocalAccess(access: LocalAccess): string {
  if (!access.enabled) return "";
  return [
    "You have been given access to a folder on this machine:",
    `  ${access.root}`,
    "Every path you use is resolved inside that folder. Absolute paths outside it are rejected.",
    "This is a real directory – be careful, and never delete something you did not create in this session.",
  ].join("\n");
}
