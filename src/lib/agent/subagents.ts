/**
 * Sub-agents — Aethryn's equivalent of Claude Code's `Task` tool and Z.AI's agentic skills.
 *
 * A sub-agent is a *specialised* mini-loop: it gets its own system prompt, its own restricted
 * tool set and its own step budget, and it returns one written result to the parent. The parent
 * never sees the sub-agent's intermediate tool calls, which keeps the main context small and
 * makes long tasks tractable.
 */

import { TOOL_META, type ToolDef } from "./tools";

export type SubAgentId = "general" | "research" | "explore" | "plan" | "review" | "verify";

export type SubAgent = {
  id: SubAgentId;
  name: string;
  description: string;
  /** Extra guidance layered on top of the shared agent constitution. */
  prompt: string;
  /** Tool names the sub-agent may call. */
  tools: string[];
  /** Default maximum tool iterations. */
  maxSteps: number;
  /** Icon hint for the UI. */
  icon: "bot" | "globe" | "search" | "map" | "shield" | "check";
};

const SHARED_CONSTITUTION = `You are a sub-agent inside Aethryn, working on one clearly-scoped task delegated by a senior agent.
Rules:
- Do the task completely and return ONE final report. Never return a plan instead of a result.
- Never ask questions. Make reasonable assumptions and state them briefly.
- Prefer primary sources. Cite URLs inline as [n] and list sources at the end when you researched anything.
- Be concrete: file paths, commands, numbers, code. No filler.
- If you cannot complete part of the task, complete everything else and state precisely what you could not do and why.`;

export const SUBAGENTS: SubAgent[] = [
  {
    id: "general",
    name: "General purpose",
    description: "A capable generalist for open-ended sub-tasks that do not fit another specialist.",
    icon: "bot",
    maxSteps: 14,
    tools: ["read_file", "list_files", "grep_files", "write_file", "edit_file", "run_command", "web_search", "fetch_url", "create_archive", "deliver_file", "load_skill"],
    prompt: `Complete the delegated task end-to-end.`,
  },
  {
    id: "research",
    name: "Researcher",
    description: "Web research with source triangulation. Use for current events, documentation, comparisons and fact-finding.",
    icon: "globe",
    maxSteps: 18,
    tools: ["web_search", "fetch_url", "read_file", "write_file", "grep_files"],
    prompt: `Research protocol:
1. Decompose the question into 3-6 precise sub-questions.
2. For each, run web_search with 2-3 different query phrasings, then fetch_url the 2-4 most authoritative hits.
3. Prefer primary sources (official docs, specs, filings, papers, release notes) and recent dates.
4. Cross-check every number or claim against at least two independent sources; explicitly flag disagreement.
5. Verify the final answer against the evidence — do not state anything you did not find.
Return a structured brief: findings first (headline conclusions), then evidence with citations [1], [2]…, then caveats and open questions.`,
  },
  {
    id: "explore",
    name: "Codebase explorer",
    description: "Fast read-only reconnaissance of a codebase: where things live, how they connect, what is missing.",
    icon: "search",
    maxSteps: 12,
    tools: ["list_files", "read_file", "grep_files", "run_command"],
    prompt: `Reconnaissance protocol:
1. list_files to map the structure (depth 3) before reading anything.
2. grep_files for the key concepts, entry points and public interfaces.
3. Read the files that matter — the entry points, the modules named in the task and their direct dependencies.
4. Never modify anything; you are read-only.
Return: a concise architecture map (paths + one-line responsibility each), the exact files that must change for the delegated task, hidden coupling or gotchas, and anything you could not determine.`,
  },
  {
    id: "plan",
    name: "Architect",
    description: "Designs an implementation plan: file layout, interfaces, data flow, risks and a step-by-step build order.",
    icon: "map",
    maxSteps: 12,
    tools: ["list_files", "read_file", "grep_files", "evaluate"],
    prompt: `Planning protocol:
1. Understand the existing code before proposing anything (read the relevant files).
2. Produce a concrete plan: exact file paths to create or edit, the interface/type of every new module, the order of implementation, and how each step is verified.
3. Call out the risky parts and the simplest thing that could possibly work.
4. Prefer the smallest design that fully satisfies the requirement. No speculative abstraction.
Return a numbered plan. Each step must name the files it touches and how to verify it is done.`,
  },
  {
    id: "review",
    name: "Code reviewer",
    description: "Independent review for correctness, security, performance and completeness.",
    icon: "shield",
    maxSteps: 14,
    tools: ["list_files", "read_file", "grep_files", "run_command"],
    prompt: `Review protocol:
1. Read the whole relevant surface — do not review from the diff alone.
2. Hunt for real defects: wrong types, missing awaits, unhandled errors, injection, secrets in code, race conditions, resource leaks, off-by-one, missing validation, broken error paths, missing tests.
3. Verify each suspected issue by reading the code (or running it) before reporting it. No speculation.
4. Rank findings: Critical / Major / Minor / Nit. For each: file:line, what breaks, why, and the concrete fix.
Return findings ranked by severity, then an overall verdict, then the top three actions.`,
  },
  {
    id: "verify",
    name: "Verifier",
    description: "Adversarial verification: tries to prove the delivered work is wrong or incomplete.",
    icon: "check",
    maxSteps: 12,
    tools: ["list_files", "read_file", "grep_files", "run_command", "web_search", "fetch_url"],
    prompt: `Verification protocol:
1. Restate the acceptance criteria you can infer from the task.
2. Try hard to REFUTE the claim that the work is complete: run the build and the tests, check the claimed files really exist, check the claimed behaviour really happens.
3. Actively look for the classic gaps: a file that was promised but not written, a placeholder left in the code, a function that returns nothing, an error path that swallows failures, a dependency that was never installed.
4. Do not fix anything — report only.
Return: PASS or FAIL per criterion, the exact command and output that proves it, and a numbered list of concrete gaps.`,
  },
];

export const subAgent = (id: string): SubAgent | undefined => SUBAGENTS.find((s) => s.id === id.toLowerCase());

export function subAgentTools(a: SubAgent): ToolDef[] {
  return a.tools
    .map((name) => {
      const def = TOOL_META[name];
      return def ? { name, def } : null;
    })
    .filter((x): x is { name: string; def: (typeof TOOL_META)[string] } => !!x)
    .map((x) => ({
      type: "function" as const,
      function: {
        name: x.name,
        description: x.def.description,
        parameters: { type: "object", properties: {}, required: [] },
      },
    }));
}

/** System prompt for a sub-agent, composed of the shared constitution plus its own protocol. */
export function subAgentPrompt(a: SubAgent): string {
  return `${SHARED_CONSTITUTION}\n\n# Your role: ${a.name}\n${a.prompt}`;
}

export const SUBAGENT_CATALOG = SUBAGENTS.map((s) => ({
  id: s.id,
  name: s.name,
  description: s.description,
  icon: s.icon,
  maxSteps: s.maxSteps,
  tools: s.tools,
}));
