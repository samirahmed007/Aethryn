/**
 * Compatibility shim — the agent implementation now lives in `src/lib/agent/`.
 */
export { executeTool, agentSystemPrompt, toolsAsText, parseTextToolCalls, TOOL_META } from "./agent/execute";
export type { AgentContext, ToolResult } from "./agent/execute";
export { TOOL_DEFS, TOOL_DEFS as AGENT_TOOLS, TOOL_META as TOOL_META_TABLE, allowedTools, toolDefsFor, toolTier, toolIsParallel } from "./agent/tools";
export type { ToolDef, ToolTier, ToolCategory, ToolMeta } from "./agent/tools";
export { SUBAGENTS, SUBAGENT_CATALOG, subAgent, subAgentPrompt, subAgentTools } from "./agent/subagents";
export type { SubAgent, SubAgentId } from "./agent/subagents";
export { BUILTIN_SKILLS, allSkills, enabledSkills, rankSkills } from "./agent/skills";
export type { Skill } from "./agent/skills";
