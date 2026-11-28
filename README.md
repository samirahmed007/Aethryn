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
| **Z.AI free tier** | `glm-4.7-flash`, `glm-4.5-flash`, `glm-4.6v-flash` — **$0 forever**, standard API + Coding Plan + Anthropic-compatible endpoints. |
| **Agentic** | 21 skills with progressive disclosure, 6 sub-agents, 23 tools with permission tiers, plan → execute → verify loop, MCP servers. |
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
seeds 31 providers / 115+ models automatically. Add a key in the UI (or `PROVIDER_*` env vars) and
start routing.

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
```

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
   ├─ tool belt exposed to the model   → 23 tools, tiered by permission
   ├─ model turn ──► tool calls ──► parallel execution → results appended
   ├─ spawn_agent  → specialised sub-agent runs its own tool loop
   ├─ verify       → independent `verify` sub-agent reviews the result
   ├─ evaluate     → scored rubric on the final answer
   └─ final answer + cost + steps + todos
```

**Tools (23)** are grouped by permission tier — `safe`, `workspace`, `exec`, `network`,
`destructive` — so you always know what an agent can reach. Tools marked parallel-safe are batched
into a single round trip; serial tools run in sequence.

**Sub-agents (6):** `general`, `research`, `explore`, `plan`, `review`, `verify`. Each has its own
tool allow-list and step budget. A sub-agent reuses the provider that already works for the parent
turn, so it never burns a second provider's quota.

**Skills (21)** use progressive disclosure, exactly like Claude Code's `SKILL.md` format: YAML
frontmatter (`name`, `description`, `category`, `tools`) plus a Markdown body that is only injected
when it matches the request. Drop your own skills in `workspace/skills/<id>/SKILL.md` and they are
picked up automatically and ranked alongside the built-ins.

**MCP:** register any Model Context Protocol server (HTTP or stdio) in *Settings → MCP servers*; its
tools are injected into the agent belt namespaced as `mcp__<server>__<tool>`.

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
