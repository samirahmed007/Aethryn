# Aethryn — Multi-provider AI Router

**Designed & developed by Samir Uddin Ahmed.**

Aethryn is a premium, self-hosted AI gateway, router and agentic workspace that sits between your
apps and **30+ model providers**. One OpenAI-compatible base URL, real routing intelligence,
agentic workflows with skills and sub-agents, live provider health, and hard cost visibility.

---

## What makes Aethryn different

| Area | Capability |
| --- | --- |
| **Routing** | Health-aware ordering, automatic circuit breaker, cost/latency/free strategies, per-request model pinning, chain fallbacks. |
| **Long output** | Every upstream call gets an explicit, model-aware `max_tokens` budget. When a provider cuts a reply Aethryn **resumes it exactly where it stopped**, de-duplicates anything the model repeats, and never shows a half-finished answer. |
| **Z.AI free tier** | `glm-4.7-flash`, `glm-4.5-flash`, `glm-4.6v-flash` — **$0 forever**, standard API + Coding Plan + Anthropic-compatible endpoints. |
| **Agentic** | 29 skills with progressive disclosure, 6 sub-agents, 24 tools with permission tiers, plan → execute → verify loop, per-session sandboxes, optional local-machine access. |
| **Long tasks** | The goal, the plan, the todo list and the full tool transcript live on the server, so *Continue* resumes the work instead of restarting it. The context window is condensed automatically before the model can run out of it. |
| **Patches** | Changing an existing file is a **proposal**: the agent submits a diff, you see it, you approve it. Nothing is written before you say yes. |
| **Workspace** | A side panel with the live file tree, a real code editor, a live preview, the agent's terminal and a publish button. Named projects in the *Workspace* page, chat sandboxes in the *Playground*, media collections in *Media Studio*. Files live on disk when you self-host and in the database when you deploy to a serverless platform — so they survive there too. |
| **MCP** | Eleven built-in MCP servers with one-click enable/disable, plus any custom HTTP or stdio server. Every server can be **tested** with one click, and MCP tools work in the **Playground** as well as in Agent mode. |
| **Media** | Image and video endpoints are **auto-configured** per provider adapter; the studio fetches the live model catalogue and lists what each provider can actually do. |
| **Gateway** | OpenAI-compatible *and* Anthropic-compatible APIs, scoped API keys, RPM/daily quotas, semantic response cache, per-request cost headers. |
| **Observability** | Live provider health, EMA latency, success rates, trip logs, cost & token analytics, per-key usage. |
| **Zero-config** | Runs with **no database** — PGlite (WASM Postgres) in-process. Point `DATABASE_URL` at Postgres and it switches automatically. |

---

## Quick start

```bash
npm install
npm run build && npm start        # http://localhost:3000
```

That's it. With no `DATABASE_URL` Aethryn boots an embedded PGlite database, applies migrations and
seeds 32 providers / 120+ models automatically. Add a key in the UI (or `PROVIDER_*` env vars) and
start routing.

### Running with no key at all

`API Free LLM` (`https://api.apisfreellm.com/v1`) needs no account and no API key — it is enabled
out of the box and is the quickest way to try a long answer or the full agentic workflow.

### Environment

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. Unset → PGlite fallback. |
| `AETHRYN_WORKSPACE` | Folder used as the agent workspace (default `./workspace`). |
| `AETHRYN_PGLITE_PATH` | Where the embedded database lives (default `./data/pglite`). |

### Scripts

```bash
npm run dev      # dev server
npm run build    # production build
npm start        # production server
npm run lint     # eslint
npm run db:generate   # drizzle schema -> SQL
npm run db:migrate   # apply migrations
npm run smoke    # check a running instance end to end
```

### The smoke test

`scripts/smoke.mjs` checks the parts of the app that must work no matter what – the workspace,
the preview, the bundler, publishing, the memory of a task and the MCP registry. It needs no API
key and cleans up after itself.

```bash
npm run smoke                                  # against http://localhost:3111
npm run smoke -- https://aethryn-pi.vercel.app # against a deployment
npm run smoke -- http://localhost:3111 --agent # also run one real agent turn
```

It exits with `1` when a check fails, so it can be used in CI.

---

## Providers & models

30+ providers ship pre-configured, grouped by what they cost you:

- **No key, free** — Pollinations, LLM7.io, Google AI Studio (rate-limited), Public OpenRouter
  free routes, DuckDuckGo, Cohere, Groq, Together, and more.
- **Free key** — Z.AI, OpenRouter, SiliconFlow, Mistral, Cerebras, GitHub Models, NVIDIA NIM,
  Google Gemini, Hugging Face, Cloudflare, DeepInfra, Groq, Chutes, GitLab, Nebius, Baseten.
- **Paid key** — OpenAI, Anthropic, xAI, Moonshot, Qwen/DashScope, Azure OpenAI, Bedrock, Vertex.
- **Media** — image and video generation providers.
- **Custom** — add any OpenAI-compatible endpoint, including local Ollama / LM Studio.

Every provider can be probed with a real capability test (chat, streaming, vision, tool calling,
reasoning, JSON mode) before you trust it.

### Z.AI (Zhipu / GLM) — the free-forever tier

| Model | Input | Output | Context |
| --- | --- | --- | --- |
| `glm-4.7-flash` | **$0** | **$0** | 200K |
| `glm-4.5-flash` | **$0** | **$0** | 128K |
| `glm-4.6v-flash` (vision) | **$0** | **$0** | 64K |

No credits, no card, no expiry. Aethryn also ships a second Z.AI provider for the **GLM Coding
Plan** endpoint (`api.z.ai/api/coding/paas/v4`) and speaks Z.AI's `thinking` / `reasoning_content`
protocol natively.

**To enable:** get a Standard API key from <https://z.ai/manage-apikey/apikey-list>, then paste it
into the *Z.AI (GLM)* provider card. `glm-4.7-flash` immediately becomes the cheapest model in the
catalog, and cost-aware routing will prefer it by default.

---

## The agentic workflow

Aethryn's agent loop is modelled on how a strong coding agent actually works — **plan → execute →
verify → delegate** — rather than a single "give it tools and hope".

```
user request
   │
   ├─ skill matching (rankSkills)      → inject the best-matching SKILL.md bodies
   ├─ tool belt exposed to the model   → 24 tools, tiered by permission
   ├─ model turn ──► tool calls ──► parallel execution → results appended
   ├─ spawn_agent  → specialised sub-agent runs its own tool loop
   ├─ verify       → independent `verify` sub-agent reviews the result
   ├─ evaluate     → scored rubric on the final answer
   └─ final answer + cost + steps + todos
```

**Tools (24)** are grouped by permission tier — `safe`, `workspace`, `exec`, `network`,
`destructive` — so you always know what an agent can reach. Tools marked parallel-safe are batched
into a single round trip; serial tools run in sequence.

**Sub-agents (6):** `general`, `research`, `explore`, `plan`, `review`, `verify`. Each has its own
tool allow-list and step budget. A sub-agent reuses the provider that already works for the parent
turn, so it never burns a second provider's quota.

**Skills (29)** use progressive disclosure, exactly like Claude Code's `SKILL.md` format: YAML
frontmatter (`name`, `description`, `category`, `tools`) plus a Markdown body that is only injected
when it matches the request. Drop your own skills in `workspace/skills/<id>/SKILL.md` and they are
picked up automatically and ranked alongside the built-ins.

**MCP:** eleven servers are built in — Sequential Thinking, Filesystem, Memory, Everything
(reference), Git, Context7, DuckDuckGo Search, GitHub, Brave Search, Playwright and DeepWiki —
each switched on or off with one click in *Settings → MCP servers*, no key needed for the free
ones. Register any other HTTP or stdio server by hand. A connected server's tools are injected
namespaced as `mcp__<server>__<tool>` and work in the **Playground** as well as in Agent mode.

A server is checked with **Test**: Aethryn connects, times the handshake and lists the tools the
server really offers. The tool list of a server that is currently unreachable is kept, so a
serverless host (where a connection cannot be held open between requests) still offers the agent
the same tools it offered the last time.

The HTTP transport speaks the full streamable-HTTP handshake: it sends `initialize`, forwards the
session id the server hands back, confirms with `notifications/initialized`, reads the answer out
of an SSE stream when the server answers with one, and reconnects by itself when the server went
to sleep between two requests.

---

## The memory of a long task

A long job does not fit in one request. When the answer is cut off, the tab is closed or the
request times out, the work has to continue where it stopped — not from the top.

Aethryn keeps that memory **on the server**, next to the workspace:

| Memory | What it holds |
| --- | --- |
| `goal` | the single objective the agent set for itself (`set_goal`) |
| `plan` | the visible checklist the user watches (`update_plan`) |
| `todos` | the structured sub-task list with statuses and notes (`todo`) |
| `transcript` | every message of the conversation, including the tool calls and their results |
| `projectId` | the project the conversation's files live in |
| counters | steps, compactions and continuations |

Because the transcript is kept server-side, the model knows **which files it already wrote and
which commands it already ran**. Pressing *Continue* resumes the task instead of restarting it,
and no work is ever written twice.

The conversation's **revision** (`epoch`) is what keeps this honest. Editing or regenerating a
turn changes the revision, and the memory of the old revision is dropped — a new request starts
from a clean slate, on purpose.

### A turn that runs out of time is never lost

On a serverless host every request has a hard time limit, and a function that is killed there
loses whatever it was still writing. Aethryn's engine watches its own clock instead: **just
before the wall** it wraps the turn up cleanly — the partial answer and every completed step are
stored, and the client is told to continue.

Press **Continue** and the next request picks the task up from the stored transcript: the model
sees the partial answer it already wrote, continues from that exact character, and anything it
repeats is dropped before it reaches the screen. This works in **agent mode and in a plain
chat** — the memory is not an agent-only feature.

The budget is 50 s on a serverless host (one second of margin under the 60 s function limit),
`AETHRYN_TURN_BUDGET_MS` overrides it, and a self-hosted install runs without one.

### One workspace, never two copies

A conversation works in exactly one folder: the chat sandbox, or the project it has been bound
to. *Save files* **moves** the sandbox into the project instead of copying it, so there is never a
second, older copy of the same work. From then on the agent works inside the project, and the
panel on the right shows the project's files.

### The context window takes care of itself

The engine estimates the size of the conversation — tool calls included — and **condenses it
before** the model rejects it:

* proactively, at 80 % of the context window (a conservative 32 k tokens when the catalogue does
  not know the real limit);
* reactively, when a provider answers that the request is too long.

The summary keeps what a continuation needs: the task and its acceptance criteria, every file
path that was created or changed, every command and its outcome, the plan, the state of every
sub-task and exactly what is left to do. File contents are dropped — they are in the workspace.
The user sees a **Context compacted** marker with the size before and after.

---

## The side workspace

The Playground has a panel down its right side that turns a conversation into a place you can
work in. It is the same idea as the workspaces in the leading AI platforms, built on your own
files.

```
┌─────────────────────────┬──────────────┬───────────────────────────┐
│ conversation            │ FILES        │  Code · Preview ·         │
│                         │  src/        │  Terminal · Publish       │
│  ▸ write_file app.tsx   │  index.html  │                           │
│  ▸ run_command npm test │  README.md   │  [code with line numbers] │
│                         │              │  ───────────────────────  │
│  “the tests are green”  │              │  [live preview]           │
└─────────────────────────┴──────────────┴───────────────────────────┘
```

| Panel | What it does |
|---|---|
| **Files** | The live tree of the folder the agent is working in. New file, upload, delete, all reflected while the agent works. Every folder is open unless you close it yourself. |
| **Chats** | In the Workspace page, every conversation that produced files — a plain chat's code is filed there automatically, under a folder named after the chat. |
| **Code** | A real editor — line numbers, syntax highlighting, editable, with an explicit **Save**. `Ctrl+S` saves too. Several files stay open at once, in tabs, and an unsaved edit survives switching to another file. |
| **Preview** | Serves the folder over HTTP and shows the page in a sandboxed frame. A `<base>` element is injected so relative assets resolve. The address bar shows what is really being served, with a reload and a copy-link button. **Run the build** executes the project's own `npm run build`. |
| **Terminal** | Every command the agent runs, with its output, streamed live. You can also type and run commands yourself in the same folder. |
| **Publish** | Takes the project live: a self-contained HTML bundle that always works, or a real deploy through Vercel, Netlify, Surge or GitHub Pages. The panel tells you which tools are actually installed. |

The panel resizes, collapses, and follows the conversation: in agent mode it shows the sandbox the
agent is working in, and in a normal chat it shows the project the conversation's files were
saved into.

In a **plain chat** (agent mode off) every answer's code blocks are filed into the
conversation's own workspace automatically, under a folder named after the chat — nothing the
model writes is ever lost in the scroll-back, and the side panel has something real to show.
The **Workspace page** lists those chat folders in its *Chats* tab.

**One folder, never two copies.** A sandbox can be filed under a project with **File under a
project** in the footer. The files are *moved*, not copied, and the conversation is bound to that
project – so the agent keeps working in the same folder, a continuation does not start a second
copy somewhere else, and the panel follows the project from then on.

---

## Three kinds of workspace

```
workspace/
  projects/<name>/   a project you keep – source code, documents, assets
  sessions/<id>/     the private sandbox one chat works in
  media/<name>/      a Media Studio collection
  skills/            your own SKILL.md files
```

A **project** is a named folder with real files. It outlives the conversation, it can be browsed,
edited, previewed and published, and it is what *Workspace* lists.

Files that used to sit loose in the workspace root are moved into an *Imported files* project the
first time the new layout is used, so nothing is lost.

### Two storage back-ends, one workspace

A serverless deployment has two problems: the application directory is read-only, and every
route runs in its own instance, so a file written by one request would be invisible to the next.
Aethryn solves both with a single storage interface that has two back-ends:

| | Where the files live | When |
|---|---|---|
| **Files on disk** | `workspace/projects`, `workspace/sessions`, `workspace/media` | A self-hosted install. Fast, permanent, and directly explorable. |
| **The database** | Two tables — `workspace_files` and `workspace_projects` | A serverless deployment (Vercel and friends). Durable, and shared between every route. |

The choice is automatic, and everything above the storage layer — the file tree, the editor, the
preview, patches, the agent's file tools, publishing — is written against the interface, so it
behaves identically either way. Set `AETHRYN_WORKSPACE_STORE=db` to force the database
back-end on a self-hosted install.

Concretely: an agent that writes `hello.txt` during a chat run can still be read back by the
preview route, the download route and the next request — on a platform where each of those is a
different machine.

### Publishing

The **Publish** panel offers five routes, and it tells you honestly which ones this machine can
actually perform:

| Target | What it does | Needs |
|---|---|---|
| **Static bundle** | Inlines the stylesheet, the scripts and the images into one self-contained `index.bundled.html` that opens from disk, offline, with no server. The original page is left untouched. | nothing |
| **Vercel** | `vercel --prod` | the `vercel` CLI, signed in |
| **Netlify** | `netlify deploy --prod` | the `netlify` CLI, signed in |
| **Surge** | `surge` | the `surge` CLI, signed in |
| **GitHub Pages** | pushes a branch and enables Pages | `git` |

The static bundle is produced by Aethryn itself and always works — including on a serverless
deployment, where the command-line targets are not available but the bundle is. The other four
need the project to exist as a real folder on the machine, so they are offered on a self-hosted
install.

### Saving the files a conversation produced

In a normal chat the model's answer is Markdown with fenced code blocks. Aethryn reads those
blocks, works out what each one should be called — the model's own `path=` when it gave one, and
otherwise a sensible name for the kind of code — and shows you exactly what will be written
before writing it.

Files land in a project folder named after the conversation, so everything a chat produces stays
together.

### Patches are proposals, never writes

Improving a file that already exists is a **proposal**. The agent calls `patch_file` with
exact-match edits, a unified diff, or new content; Aethryn computes the diff and shows it to
you; nothing is written until you press **Apply**. Exact edits fail loudly when the target text
no longer matches rather than corrupting the file. A dependency-free LCS engine produces standard
`diff -u` output.

### Giving the agent your local machine

The agent normally works inside its own sandbox and cannot touch anything else. Switch on
**Settings → Workspace & local environment** and it works in a folder you choose on your
computer instead — the freedom a local coding agent has, with the same permission tiers and the
same approval gate for edits.

Only that one folder is unlocked. Absolute paths inside it are fine; anything outside it is
rejected. The setting is off by default and the interface says plainly that the agent can create,
edit and delete real files there.

### Media Studio collections

Generated images and videos can be copied straight into a **collection** — a folder in the
workspace — together with the prompt that made them, so an asset belongs to a project instead of
floating in a library.

---

## Never a truncated answer

Free OpenAI-compatible providers usually apply their own small output cap unless the request asks
for more. Aethryn now handles this end to end:

1. **An explicit budget.** Every upstream request carries a model-aware `max_tokens`
   (`max_completion_tokens` for reasoning families such as o-series and gpt-5), sized against the
   model's real context window and clamped so the prompt always fits.
2. **Graceful downgrade.** If a provider rejects the budget, Aethryn halves it and retries rather
   than failing the request.
3. **Automatic continuation.** When a reply still ends early — an explicit `finish_reason: length`,
   a dropped connection, or text that plainly stops mid-sentence — Aethryn resumes **exactly where
   it stopped**, quoting the tail of the partial answer so the model picks up mid-thought instead of
   starting over.
4. **No duplicates, no loops.** A continuation that re-sends what you already read is de-duplicated
   *before* it reaches you, and a continuation that produces nothing new ends the turn instead of
   looping.
5. **Context compaction.** When the conversation approaches the model's limit it is condensed
   automatically so the task can keep going.

---

## Per-session workspaces and reviewed patches

Every Playground chat owns a private sandbox. The agent writes files, installs dependencies,
runs builds and tests **inside that folder** — two conversations never share files. The same
files are live in the side panel while it works.

Improving a file that already exists is a **proposal**, not a silent rewrite: see
[Patches are proposals](#patches-are-proposals-never-writes) above.

---

## Media & endpoints

Image and video adapters know how each platform is actually shaped — OpenAI's `images/generations`,
Gemini's `:generateContent` with an `IMAGE` response modality, Cloudflare Workers AI's `run/{model}`,
fal.ai, Replicate and Pollinations. **Auto-configure endpoints** fills in the correct chat, models,
image and video paths for the selected adapter, and *Refresh models* in Media Studio pulls the live
catalogue from every enabled provider so both the image and video sections list exactly what can be
generated right now.

---

## Gateway API

```
/v1/chat/completions     OpenAI-compatible (streaming, tools, vision)
/v1/messages             Anthropic-compatible (incl. extended thinking)
/v1/models               Catalogue of everything routable
/v1/images/generations   Image generation
/v1/videos/generations   Video generation
```

Response headers tell you exactly what happened:

```
x-aethryn-provider: pollinations
x-aethryn-model: openai
x-aethryn-cache: hit | miss
x-aethryn-cost: 0.000123
```

**API keys** (issued in *API & Gateway*) carry a scope, an optional RPM limit, daily request and
token quotas, model allow/deny lists, and a `free-only` switch. Enforcement happens in the gateway,
not in the UI, so a key can never exceed its budget.

**Semantic cache:** identical requests (SHA-256 of the normalised body) are served from
`cache_entries`, skipping tools, images and streaming so nothing breaks.

---

## Routing intelligence

- **Health-aware ordering** — each provider keeps a rolling score from its success rate and
  EMA latency. Degraded providers slide down the list.
- **Circuit breaker** — 3 consecutive server/timeout failures (or a 75% failure ratio) trip the
  provider for 90 seconds; the router skips it entirely and tries the next one.
- **Strategies** — `fallback` (default), `round-robin`, `random`, `fastest`, `cheapest`,
  `healthiest`, plus `preferFreeModels` which reorders free models ahead of paid ones.
- **Cost awareness** — every request is priced from a per-model table; the cheapest viable model
  wins when you ask for it.
- **Rate-limit recovery** — when every provider is rate-limited, Aethryn parses the providers' own
  retry hints and waits for the shortest workable window before retrying.

---

## Observability

*Health & Analytics* shows live provider status, success rate, average and last latency, health
score, model counts, free-model counts, and the cheapest price per provider. The router's own
circuit-breaker history is one click away, and *Cost & usage* breaks spend down by provider,
model and API key.

---

## Stack

Next.js 16 (App Router) · React 19 · TypeScript 5.9 · Tailwind CSS 4 · Drizzle ORM ·
PostgreSQL / PGlite · Zod-free lightweight validation · ESLint 9 · PWA manifest.

---

## Licence

MIT © Samir Uddin Ahmed
