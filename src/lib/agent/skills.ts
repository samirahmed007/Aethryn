/**
 * Skill engine — Aethryn's implementation of the "Agent Skills" pattern pioneered by Claude Code
 * and adopted by Z.AI's agentic runtime.
 *
 * A skill is a folder (or a built-in record) containing a `SKILL.md` with YAML frontmatter:
 *
 * ```markdown
 * ---
 * name: frontend-design
 * description: Create distinctive, production-grade, accessible and responsive UI/UX.
 * allowed-tools: read_file, write_file, edit_file
 * ---
 * # Frontend design
 * - Commit to a bold aesthetic direction …
 * ```
 *
 * Progressive disclosure is the key idea:
 *  1. The **name + description** of every skill is always in the model's context (cheap).
 *  2. The **full body** is loaded on demand through the `load_skill` tool (only when relevant).
 *  3. **Supporting files** referenced from the body are read on demand too.
 *
 * Skills can live in three places:
 *  - built-in (compiled into the app),
 *  - the database (created in the UI),
 *  - a `skills/` folder inside the agent workspace (drop a SKILL.md in and it is picked up).
 */

import fs from "node:fs";
import path from "node:path";
import { db } from "@/db";
import { skills as skillsTable } from "@/db/schema";
import { eq } from "drizzle-orm";
import { WS_ROOT } from "../workspace";

export type Skill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  builtin: boolean;
  enabled: boolean;
  /** Tools the skill is allowed to use, if restricted. */
  allowedTools?: string[];
  /** Where the skill came from: builtin | db | workspace */
  source?: "builtin" | "db" | "workspace";
  /** File path of the backing SKILL.md, when file-based. */
  file?: string;
  category?: string;
};

/* ------------------------------------------------------------------ */
/*  Frontmatter parsing (minimal YAML subset)                          */
/* ------------------------------------------------------------------ */

function parseFrontmatter(text: string): { data: Record<string, any>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, any> = {};
  for (const raw of m[1].split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val: any = line.slice(i + 1).trim();
    if (/^\[.*\]$/.test(val)) {
      val = val
        .slice(1, -1)
        .split(",")
        .map((s: string) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else {
      val = val.replace(/^["']|["']$/g, "");
      if (val === "true") val = true;
      else if (val === "false") val = false;
      else if (val !== "" && !Number.isNaN(Number(val))) val = Number(val);
    }
    data[key] = val;
  }
  return { data, body: m[2].trim() };
}

/* ------------------------------------------------------------------ */
/*  Built-in skills                                                     */
/* ------------------------------------------------------------------ */

type BuiltinSkill = Omit<Skill, "enabled" | "builtin" | "source"> & { tools?: string[]; category?: string };

const B = (id: string, description: string, category: string, instructions: string, tools?: string[]): BuiltinSkill => ({
  id,
  name: id,
  description,
  category,
  instructions: instructions.trim(),
  tools,
});

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  B(
    "project-builder",
    "Scaffold, build, install dependencies, run and test complete software projects (web apps, APIs, CLIs, libraries) inside the workspace.",
    "engineering",
    `# Project builder
1. Clarify the goal silently; choose the simplest stack that satisfies it (plain HTML/JS for static, Vite/Next for apps, FastAPI/Express for APIs).
2. Create a project folder, e.g. \`my-app/\`. Write a README with run instructions.
3. Write files in small, complete units (use write_file with append=true for very large files; never leave placeholders like "...rest of code").
4. Install dependencies with run_command (npm install / pip install -r requirements.txt). Use a virtualenv for Python when needed: \`python3 -m venv .venv && . .venv/bin/activate\`.
5. Run the build/tests. Read ALL errors. Fix the root cause, re-run. Repeat until green.
6. For servers use run_command with background=true, then read_process_log, then probe with curl. Stop it with stop_process when done.
7. Finish with: file tree, how to run, what was verified. Offer a ZIP via create_archive + deliver_file.`,
    ["read_file", "write_file", "edit_file", "run_command", "create_archive", "deliver_file", "list_files"],
  ),
  B(
    "frontend-design",
    "Create distinctive, production-grade, accessible and responsive UI/UX (HTML/CSS/React) that avoids generic AI aesthetics.",
    "design",
    `# Frontend design
- Commit to a bold, coherent aesthetic direction (editorial, brutalist, glassmorphism, retro-futurist, luxury minimal…). Never default to purple-gradient-on-white.
- Define a design system first: CSS variables for colours, a 4/8px spacing scale, 2 font families (display + body), radius & shadow tokens.
- Typography with hierarchy and rhythm; generous whitespace; real content, no lorem ipsum.
- Motion: purposeful transitions (150–300ms), staggered reveals, hover/focus states. Respect prefers-reduced-motion.
- Responsive from 360px up; touch targets ≥44px; semantic HTML; WCAG AA contrast; visible focus.
- Verify by opening/serving the page and checking the console; when possible screenshot with a headless browser.`,
    ["read_file", "write_file", "edit_file", "run_command", "generate_image"],
  ),
  B(
    "deep-research",
    "Multi-step web research with source triangulation and a cited, structured report.",
    "research",
    `# Deep research
1. Decompose the question into 3–8 sub-questions.
2. For each: run web_search with varied queries, then fetch_url on the 2–4 most authoritative results. Prefer primary sources, official docs, recent dates.
3. Record findings in the plan (update_plan) as you go. Cross-check numbers across ≥2 sources; flag disagreement.
4. Write the report: executive summary, key findings, details per sub-question, caveats, and a numbered source list. Cite inline as [1], [2].
5. Save long reports to a .md file in the workspace and deliver_file it as well.`,
    ["web_search", "fetch_url", "write_file", "read_file"],
  ),
  B(
    "office-documents",
    "Create Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and PDF files programmatically.",
    "documents",
    `# Office documents
- Install libs on demand: \`pip install python-docx openpyxl python-pptx reportlab matplotlib\`.
- DOCX: python-docx — headings, styles, tables, images, page breaks. XLSX: openpyxl — formulas (not hard-coded values), number formats, column widths, freeze panes, charts. PPTX: python-pptx — consistent layouts, one idea per slide. PDF: reportlab (platypus) or render HTML→PDF if a tool is available.
- Generate charts with matplotlib to PNG then embed.
- After creating, re-open the file in Python to validate, then deliver_file each output.`,
    ["run_command", "write_file", "deliver_file"],
  ),
  B(
    "data-analysis",
    "Analyse CSV/Excel/JSON data with pandas, build charts and write insights.",
    "data",
    `# Data analysis
1. \`pip install pandas matplotlib seaborn openpyxl\` if missing.
2. Load, inspect (shape, dtypes, nulls, describe). State assumptions.
3. Clean → analyse → visualise. Save charts as PNG in an \`output/\` folder.
4. Report: headline insights first, then evidence (tables/charts), then recommendations. Deliver the charts and cleaned data via deliver_file.`,
    ["run_command", "write_file", "read_file", "deliver_file"],
  ),
  B(
    "debugging",
    "Systematic root-cause debugging: reproduce, isolate, fix, and add a regression test.",
    "engineering",
    `# Debugging
1. Reproduce the failure with a minimal command; capture the exact error.
2. Form 2–3 hypotheses; test the cheapest first using logs, prints, grep_files and read_file.
3. Fix the root cause, not the symptom. Keep the change minimal.
4. Re-run the reproduction and the full test suite. Add a regression test.
5. Summarise cause, fix and verification.`,
    ["run_command", "read_file", "grep_files", "edit_file", "write_file"],
  ),
  B(
    "code-review",
    "Review code for correctness, security, performance, readability and test coverage.",
    "engineering",
    `# Code review
Read the code fully (list_files → read_file). Report findings grouped by severity (Critical / Major / Minor / Nit) with file:line, why it matters, and a concrete fix. Check: input validation, authz, injection, secrets, error handling, concurrency, N+1 queries, memory leaks, dead code, tests. Finish with an overall verdict and top 3 actions.`,
    ["list_files", "read_file", "grep_files", "run_command"],
  ),
  B(
    "test-driven-development",
    "Write failing tests first, then implement until they pass; refactor safely.",
    "engineering",
    `# TDD
Red → Green → Refactor. Write the smallest failing test (pytest/vitest/jest/go test), run it to see it fail for the right reason, implement the minimum, run again, refactor, run again. Keep each cycle tiny. Report the final test output.`,
    ["run_command", "write_file", "edit_file", "read_file"],
  ),
  B(
    "algorithmic-art",
    "Generative / creative-coding art with p5.js or canvas/SVG as self-contained HTML.",
    "design",
    `# Algorithmic art
Create a single self-contained HTML file (p5.js from CDN or raw canvas/SVG). Use a seeded PRNG so results are reproducible, expose a few parameters (seed, palette, density) with on-page controls, make it responsive, and include a "Save PNG" button. Explain the concept briefly. Preview by rendering the file in the chat as an html code block.`,
    ["write_file", "generate_image", "run_command"],
  ),
  B(
    "skill-creator",
    "Author a new reusable skill (name, description, instructions) the user can save in Aethryn.",
    "meta",
    `# Skill creator
Interview the user briefly, then output a skill as three parts: **name** (kebab-case), **description** (one sentence stating WHEN to use it), **instructions** (numbered steps, checklists, templates, pitfalls). Keep instructions concise and imperative. Tell the user to paste it in Workspace → Skills → New skill.`,
  ),
  B(
    "doc-writing",
    "Write polished long-form documents: specs, READMEs, reports, proposals, blog posts.",
    "documents",
    `# Doc writing
Outline first, confirm structure internally, then write section by section. Use clear headings, short paragraphs, concrete examples and tables where useful. Write long documents to a file in chunks (append=true) so nothing is cut off, then deliver_file. Proofread for consistency and tone.`,
    ["write_file", "read_file", "deliver_file"],
  ),
  B(
    "agentic-workflow",
    "Operate as a rigorous autonomous agent: plan, execute, self-verify, and delegate to sub-agents.",
    "agentic",
    `# Agentic workflow (Claude Code / Z.AI style)
1. **Orient** — restate the goal in one sentence and identify the acceptance criteria. If the request is ambiguous in a way that changes the work, choose the most useful interpretation and state it.
2. **Plan** — call update_plan with a checklist of 3–8 concrete, verifiable steps before touching files. Exactly one item in_progress.
3. **Delegate** — for anything broad (research, codebase mapping, review, verification), call spawn_agent with the specialist (research / explore / plan / review / verify) instead of doing it inline. Give the sub-agent a complete, self-contained brief.
4. **Execute** — smallest verifiable step at a time. Prefer read before write. Run the code; do not assume it works.
5. **Verify** — before answering, prove the work: run the build/tests, list the files, or call evaluate with the acceptance criterion. Use the \`verify\` sub-agent for a second opinion on anything high-stakes.
6. **Report** — final answer states: what was done, where the files are, how to run/verify it, and any caveats. Deliver artefacts with deliver_file / create_archive.
Never stop at a partial result. Never claim something works that you did not run.`,
    ["spawn_agent", "evaluate", "update_plan", "todo"],
  ),
  B(
    "context-engineering",
    "Keep long-running agent sessions inside the context window using compaction, sub-agents and breadcrumbs.",
    "agentic",
    `# Context engineering
- Before a long job, summarise the goal into a short "brief" and keep it stable in the plan.
- When the transcript grows, delegate exploration to the \`explore\` sub-agent instead of reading everything yourself — its one-paragraph result is far cheaper than 20 file dumps.
- Store durable findings in workspace files (e.g. \`notes/findings.md\`) and re-read them instead of re-deriving.
- Use read_context to recover compacted history rather than asking the user to repeat themselves.
- Never paste the same large file twice: reference paths, not contents.`,
    ["spawn_agent", "read_context", "read_file", "write_file"],
  ),
  B(
    "api-architecture",
    "Design production REST/GraphQL APIs: resource modelling, versioning, errors, pagination, idempotency.",
    "engineering",
    `# API architecture
- Model resources deliberately; nouns in paths, HTTP verbs as actions.
- Errors: one machine-readable shape (\`{ error: { code, message, details } }\`) with correct status codes; never leak stack traces.
- Version from day one (\`/v1\`). Adopt additive change discipline and document deprecations.
- Pagination: cursor-based for large collections, with a stable sort key.
- Idempotency keys on every mutating endpoint that can be retried.
- Auth: least privilege, short-lived tokens, and per-scope rate limits.
- Publish an OpenAPI document and validate examples against it.`,
    ["write_file", "read_file", "edit_file"],
  ),
  B(
    "security-audit",
    "Threat-model and audit an application or codebase for real, exploitable security issues.",
    "engineering",
    `# Security audit
1. Map the trust boundaries: entry points, authn/authz checks, data stores, outbound calls.
2. For each input path check: injection (SQL/NoSQL/command/template), path traversal, SSRF, deserialisation, XSS, IDOR, mass assignment.
3. Check secrets handling (in code, logs, client bundles), authz on every route, and default-allow CORS.
4. Check the agent/tool surface especially: command injection via tool arguments, workspace escape via path traversal, and prompt-injection from fetched web content.
5. Verify findings by reading the code or reproducing them. Report only issues you can substantiate.
Severity: Critical / High / Medium / Low, each with impact, evidence and the exact fix.`,
    ["read_file", "grep_files", "list_files", "run_command"],
  ),
  B(
    "prompt-engineering",
    "Design, refine and harden system prompts and tool definitions for reliable agent behaviour.",
    "meta",
    `# Prompt engineering
- State the role, the operating procedure, the output contract and the failure behaviour explicitly. Ambiguity is the enemy.
- Prefer positive instructions ("always cite sources") over negative ones ("never invent facts").
- Make the success criteria checkable: a length, a format, a checklist.
- Put the highest-priority instruction first and repeat it at the end when it matters.
- For tool definitions: one action per tool, a precise description, and narrow, required parameters.
- Version and A/B prompts; keep a regression set of 10–20 representative tasks and score every change against it.`,
  ),
  B(
    "performance-tuning",
    "Profile and optimise slow code: database queries, render paths, bundle size, algorithmic complexity.",
    "engineering",
    `# Performance tuning
1. Measure first: add instrumentation or use the existing profiler. Never optimise from intuition.
2. Find the dominant cost (CPU, IO, network, render). Optimise that one.
3. Typical wins: N+1 queries → batched/jOINed queries; unbounded fetches → pagination; O(n²) loops → hash maps; re-renders → memoisation and stable props; oversized payloads → compression + field selection.
4. Re-measure after each change and keep only what is measurably faster.
Report: the bottleneck, the fix, before/after numbers, and the regression risk.`,
    ["run_command", "read_file", "grep_files", "edit_file"],
  ),
  B(
    "git-workflow",
    "Use git properly inside the workspace: inspect history, create branches, stage precise changes, write good commits.",
    "engineering",
    `# Git workflow
- Read before writing: \`git status\`, \`git log --oneline -20\`, \`git diff\` to understand the existing conventions.
- Branch per task. Commit in small, logical units with imperative-mood subjects and a body explaining *why*.
- Never commit secrets, build output or dependency directories — check \`git status\` for untracked noise before staging.
- Use \`git add -p\`-style precision; avoid \`git add .\` in a dirty repo.
- Before pushing: run the test suite and the build.`,
    ["run_command", "read_file", "write_file", "edit_file"],
  ),
  B(
    "deployment",
    "Prepare and ship an app: environments, build settings, health checks, rollbacks and observability.",
    "engineering",
    `# Deployment
- Enumerate configuration as environment variables; never commit secrets. Provide a documented \`.env.example\`.
- Make the build reproducible: lock the dependency versions, pin the runtime, and make the build command deterministic.
- Health check: a cheap endpoint that verifies the app and its critical dependencies.
- Zero-downtime: release in stages, keep a rollback path, and make schema changes backwards compatible (expand → migrate → contract).
- After shipping, verify with a real request against the deployed URL and check the logs/metrics.`,
    ["run_command", "read_file", "write_file", "edit_file", "web_search"],
  ),
  B(
    "accessibility",
    "Audit and fix UI accessibility: semantics, keyboard operation, focus, contrast, screen-reader output.",
    "design",
    `# Accessibility
- Semantic HTML first: headings in order, landmarks, real buttons and links, labels for every control.
- Full keyboard operation, visible focus rings, and a logical tab order. Every mouse-only interaction needs a keyboard equivalent.
- Contrast ≥ 4.5:1 for text (3:1 for large text). Never encode meaning in colour alone.
- Announce dynamic changes via \`aria-live\`; keep \`aria-expanded\`/\`aria-pressed\` truthful.
- Respect \`prefers-reduced-motion\`.
- Target ≥44px touch targets; support 200% zoom without loss of content.
Verify with a keyboard-only pass and an automated axe/Lighthouse scan.`,
    ["read_file", "edit_file", "write_file", "run_command"],
  ),
  B(
    "seo-content",
    "Write search-optimised, genuinely useful content with correct metadata, structure and internal linking.",
    "documents",
    `# SEO & content
- One H1 per page that matches the search intent; a logical H2/H3 hierarchy beneath it.
- Title under 60 characters, meta description under 155, both written for humans first.
- Answer the query in the first 100 words. Use short paragraphs, descriptive headings and real, specific detail — no keyword stuffing.
- Internal links with meaningful anchor text; canonical URLs; Open Graph and Twitter cards; alt text on every meaningful image.
- Structured data (JSON-LD) for the page type. Include a sitemap and robots policy.`,
    ["write_file", "read_file", "edit_file", "web_search"],
  ),
];

/* ------------------------------------------------------------------ */
/*  Workspace-discovered skills                                         */
/* ------------------------------------------------------------------ */

function readWorkspaceSkills(): Skill[] {
  const out: Skill[] = [];
  const root = path.join(WS_ROOT, "skills");
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return out;
  }
  for (const dir of dirs) {
    const file = path.join(root, dir, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    try {
      const raw = fs.readFileSync(file, "utf8");
      const { data, body } = parseFrontmatter(raw);
      const id = String(data.name || dir).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
      out.push({
        id,
        name: String(data.name || dir),
        description: String(data.description || ""),
        instructions: body,
        builtin: false,
        enabled: data.enabled !== false,
        allowedTools: Array.isArray(data["allowed-tools"]) ? (data["allowed-tools"] as string[]) : undefined,
        source: "workspace",
        file,
        category: data.category ? String(data.category) : "workspace",
      });
    } catch {
      /* ignore malformed skill */
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Public API                                                          */
/* ------------------------------------------------------------------ */

export async function allSkills(disabled: string[]): Promise<Skill[]> {
  let custom: Skill[] = [];
  try {
    const rows = await db.select().from(skillsTable);
    custom = rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      instructions: r.instructions,
      builtin: false,
      enabled: r.enabled,
      source: "db",
    }));
  } catch {
    custom = [];
  }
  const builtin: Skill[] = BUILTIN_SKILLS.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    instructions: s.instructions,
    builtin: true,
    enabled: !disabled.includes(s.id),
    allowedTools: s.tools,
    source: "builtin",
    category: s.category,
  }));
  const fromWs = readWorkspaceSkills().map((s) => ({ ...s, enabled: s.enabled && !disabled.includes(s.id) }));
  return [...builtin, ...fromWs, ...custom];
}

export async function enabledSkills(disabled: string[]): Promise<Skill[]> {
  return (await allSkills(disabled)).filter((s) => s.enabled);
}

/**
 * Ranks skills against a free-text task so the agent can be told which skill is most likely
 * relevant. Pure lexical scoring — no model call, no latency.
 */
export function rankSkills(skills: Skill[], task: string, limit = 5): { skill: Skill; score: number }[] {
  const words = task
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((w) => w.length > 2);
  const uniq = new Set(words);
  const scored = skills.map((s) => {
    const hay = `${s.name} ${s.description} ${s.category ?? ""}`.toLowerCase();
    let score = 0;
    for (const w of uniq) if (hay.includes(w)) score += 1;
    // The description is the trigger, so weight it higher than the name.
    for (const w of uniq) if (s.description.toLowerCase().includes(w)) score += 1.5;
    if (s.name.toLowerCase().includes(task.toLowerCase().slice(0, 24)) && task.length > 6) score += 4;
    return { skill: s, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

export { parseFrontmatter };
