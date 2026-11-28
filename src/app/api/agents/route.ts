import { json, wrap } from "@/lib/api";
import { SUBAGENT_CATALOG } from "@/lib/agent/subagents";
import { TOOL_DEFS, TOOL_META } from "@/lib/agent/tools";

export const dynamic = "force-dynamic";

/**
 * The agentic capability catalogue: every sub-agent Aethryn can delegate to, and every tool the
 * agent can call. Used by the Skills &amp; Agents page and by the Playground agent panel.
 */
export const GET = wrap(async () =>
  json({
    agents: SUBAGENT_CATALOG,
    tools: TOOL_DEFS.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      tier: TOOL_META[t.function.name]?.tier ?? "safe",
      category: TOOL_META[t.function.name]?.category ?? "fs",
      parallel: TOOL_META[t.function.name]?.parallel ?? false,
      label: TOOL_META[t.function.name]?.label ?? t.function.name,
    })),
  }),
);
