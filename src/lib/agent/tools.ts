/**
 * Tool registry for the Aethryn agent.
 *
 * Every tool declares:
 *  - a JSON-schema function definition (handed to the model),
 *  - a **permission tier** that decides whether the tool may run,
 *  - an optional **approval gate** for destructive operations,
 *  - a **parallel safety flag** so read-only tools can run concurrently.
 *
 * The permission model is adapted from Claude Code's tool-permission model and tightened for a
 * self-hosted agent: reading is always allowed, writing to the sandbox is allowed, and anything
 * that touches the host outside the sandbox (shell, network egress to arbitrary hosts, deletes)
 * is gated by the operator's settings.
 */

export type ToolTier = "safe" | "workspace" | "exec" | "network" | "destructive";

export type ToolCategory = "plan" | "fs" | "exec" | "web" | "media" | "skill" | "agent" | "mcp";

export type ToolDef = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ToolMeta = {
  name: string;
  tier: ToolTier;
  category: ToolCategory;
  /** Can be executed concurrently with other tools in the same batch. */
  parallel: boolean;
  /** Human readable label used in the UI. */
  label: string;
  description: string;
};

const fn = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): ToolDef => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });

const S = { type: "string" };
const N = { type: "number" };
const B = { type: "boolean" };
const ARR = { type: "array", items: S };

/* ------------------------------------------------------------------ */
/*  Tool definitions                                                    */
/* ------------------------------------------------------------------ */

export const TOOL_DEFS: ToolDef[] = [
  fn(
    "update_plan",
    "Create or update the visible task plan. Call this at the start of any multi-step task and whenever progress changes. Exactly one item should be in_progress.",
    {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: { text: S, status: { type: "string", enum: ["pending", "in_progress", "done"] } },
          required: ["text", "status"],
        },
      },
    },
    ["items"],
  ),
  fn("list_files", "List files and folders in the workspace as a tree.", { path: { ...S, description: "Relative folder, default workspace root" }, depth: N }),
  fn("read_file", "Read a text file from the workspace. Optionally a line range.", { path: S, start_line: N, end_line: N }, ["path"]),
  fn("write_file", "Create or overwrite a file (or append). For very large files write in several calls using append=true. Never truncate with placeholders.", { path: S, content: S, append: B }, ["path", "content"]),
  fn("edit_file", "Replace text in an existing file. 'find' must match exactly.", { path: S, find: S, replace: S, all: B }, ["path", "find", "replace"]),
  fn(
    "patch_file",
    "Propose a PATCH to an existing file instead of rewriting it. The user reviews the diff and approves it, so use this whenever you are improving a file that already exists. Provide either exact-match 'edits' ([{find, replace}]), a unified 'diff', or the full new 'content'.",
    {
      path: S,
      edits: { ...ARR, description: "Array of {find, replace} pairs. 'find' must match the file exactly." },
      diff: { ...S, description: "A unified diff (diff -u format)." },
      content: { ...S, description: "The complete new file content." },
      kind: { ...S, description: "create | update | delete. Default: update (or create when the file does not exist)." },
      reason: { ...S, description: "One line explaining what the change does – shown in the approval prompt." },
    },
    ["path"],
  ),
  fn("delete_path", "Delete a file or folder in the workspace.", { path: S }, ["path"]),
  fn("move_path", "Move or rename a file or folder.", { from: S, to: S }, ["from", "to"]),
  fn("grep_files", "Search file contents with a regular expression (like grep -rn).", { pattern: S, path: S, max_results: N }, ["pattern"]),
  fn("run_command", "Run a shell command in the workspace (npm, pip, python, node, git, curl, tests…). Set background=true for servers and watchers.", { command: S, cwd: { ...S, description: "Relative working dir" }, timeout_sec: N, background: B }, ["command"]),
  fn("read_process_log", "Read the output of a background process.", { id: S, tail_chars: N }, ["id"]),
  fn("stop_process", "Stop a background process.", { id: S }, ["id"]),
  fn("web_search", "Search the web. Returns titles, URLs and snippets.", { query: S, max_results: N }, ["query"]),
  fn("fetch_url", "Fetch a web page or text resource and return readable text.", { url: S, max_chars: N }, ["url"]),
  fn("create_archive", "Create a ZIP archive from workspace paths and make it downloadable.", { paths: ARR, output: { ...S, description: "e.g. output/project.zip" } }, ["paths", "output"]),
  fn("extract_archive", "Extract a ZIP archive inside the workspace.", { path: S, dest: S }, ["path", "dest"]),
  fn("generate_image", "Generate an image with the configured image models and save it into the workspace.", { prompt: S, filename: S }, ["prompt"]),
  fn("deliver_file", "Present a workspace file to the user as a downloadable deliverable.", { path: S, description: S }, ["path"]),
  fn("load_skill", "Load the full instructions of a skill by name before starting a task it applies to.", { name: S }, ["name"]),
  fn(
    "spawn_agent",
    "Delegate a self-contained sub-task to a specialised sub-agent (explorer, planner, reviewer, verifier, researcher). The sub-agent runs with its own tool budget and returns a single written result. Use this to parallelise research or to get an independent second opinion instead of doing everything inline.",
    {
      task: { ...S, description: "The complete, self-contained task for the sub-agent." },
      agent: { ...S, description: "Sub-agent type: research | explore | plan | review | verify | general. Defaults to general." },
      model: { ...S, description: "Optional model override (provider::model or a combo name)." },
      max_steps: { ...N, description: "Maximum tool iterations for the sub-agent (default 12)." },
    },
    ["task"],
  ),
  fn(
    "evaluate",
    "Evaluate a boolean condition against the current task and record the result. Use it to make verification explicit and auditable (e.g. 'the build succeeds', 'the file exists').",
    { expression: { ...S, description: "A short, human-readable statement of what is being checked." }, passed: B, evidence: { ...S, description: "Optional evidence (command output, file path)." } },
    ["expression", "passed"],
  ),
  fn(
    "read_context",
    "Read back a slice of the conversation that was compacted away, or inspect the current agent state (plan, files touched, running processes, remaining budget).",
    { what: { ...S, description: "One of: plan | files | processes | budget | history" } },
    ["what"],
  ),
  fn(
    "set_goal",
    "State the single objective of this task in one sentence. The goal is pinned to the conversation, survives context compaction and is shown to the user, so a long task keeps its direction even after the context is condensed. Call it once, as soon as you understand what is being asked.",
    { text: S },
    ["text"],
  ),
  fn(
    "todo",
    "Maintain a structured checklist of sub-tasks. Equivalent to update_plan but designed for long-running work where each todo carries its own status and notes.",
    { action: { type: "string", enum: ["add", "update", "list", "clear"] }, id: N, text: S, status: { type: "string", enum: ["pending", "in_progress", "done", "blocked"] }, notes: S },
    ["action"],
  ),
  fn(
    "search_history",
    "Search the workspace and the conversation history for a pattern when you are not sure where something lives.",
    { query: S, scope: { type: "string", enum: ["workspace", "conversation"] } },
    ["query"],
  ),
];

/* ------------------------------------------------------------------ */
/*  Metadata                                                            */
/* ------------------------------------------------------------------ */

const META: Record<string, Omit<ToolMeta, "name" | "description">> = {
  update_plan: { tier: "safe", category: "plan", parallel: false, label: "Plan" },
  list_files: { tier: "safe", category: "fs", parallel: true, label: "List files" },
  read_file: { tier: "safe", category: "fs", parallel: true, label: "Read file" },
  write_file: { tier: "workspace", category: "fs", parallel: false, label: "Write file" },
  edit_file: { tier: "workspace", category: "fs", parallel: false, label: "Edit file" },
  patch_file: { tier: "workspace", category: "fs", parallel: false, label: "Patch file" },
  delete_path: { tier: "destructive", category: "fs", parallel: false, label: "Delete" },
  move_path: { tier: "workspace", category: "fs", parallel: false, label: "Move" },
  grep_files: { tier: "safe", category: "fs", parallel: true, label: "Grep" },
  run_command: { tier: "exec", category: "exec", parallel: false, label: "Run command" },
  read_process_log: { tier: "safe", category: "exec", parallel: true, label: "Process log" },
  stop_process: { tier: "exec", category: "exec", parallel: false, label: "Stop process" },
  web_search: { tier: "network", category: "web", parallel: true, label: "Web search" },
  fetch_url: { tier: "network", category: "web", parallel: true, label: "Fetch URL" },
  create_archive: { tier: "workspace", category: "fs", parallel: false, label: "Archive" },
  extract_archive: { tier: "workspace", category: "fs", parallel: false, label: "Extract" },
  generate_image: { tier: "network", category: "media", parallel: false, label: "Generate image" },
  deliver_file: { tier: "safe", category: "fs", parallel: false, label: "Deliver" },
  load_skill: { tier: "safe", category: "skill", parallel: true, label: "Load skill" },
  spawn_agent: { tier: "network", category: "agent", parallel: false, label: "Sub-agent" },
  evaluate: { tier: "safe", category: "plan", parallel: false, label: "Evaluate" },
  read_context: { tier: "safe", category: "plan", parallel: true, label: "Context" },
  todo: { tier: "safe", category: "plan", parallel: false, label: "Todo" },
  set_goal: { tier: "safe", category: "plan", parallel: false, label: "Goal" },
  search_history: { tier: "safe", category: "plan", parallel: true, label: "Search history" },
};

export const TOOL_META: Record<string, ToolMeta> = Object.fromEntries(
  TOOL_DEFS.map((t): [string, ToolMeta] => {
    const m = META[t.function.name];
    return [
      t.function.name,
      {
        name: t.function.name,
        description: t.function.description,
        tier: m?.tier ?? "safe",
        category: m?.category ?? "fs",
        parallel: m?.parallel ?? false,
        label: m?.label ?? t.function.name,
      },
    ];
  }),
);

export const toolTier = (name: string): ToolTier => TOOL_META[name]?.tier ?? "safe";
export const toolIsParallel = (name: string): boolean => TOOL_META[name]?.parallel ?? false;

/**
 * Tools that are safe to run for a given set of permissions. `shellEnabled` maps to the
 * `exec` tier, and `networkEnabled` maps to `network`; `allowDestructive` unlocks deletions.
 */
export function allowedTools(opts: { shellEnabled: boolean; networkEnabled?: boolean; allowDestructive?: boolean }): Set<string> {
  const out = new Set<string>();
  for (const t of Object.values(TOOL_META)) {
    if (t.tier === "exec" && !opts.shellEnabled) continue;
    if (t.tier === "network" && opts.networkEnabled === false) continue;
    if (t.tier === "destructive" && !opts.allowDestructive) continue;
    out.add(t.name);
  }
  return out;
}

/** The JSON-schema tool list handed to the model, filtered by permission. */
export function toolDefsFor(allowed: Set<string>): ToolDef[] {
  return TOOL_DEFS.filter((t) => allowed.has(t.function.name));
}
