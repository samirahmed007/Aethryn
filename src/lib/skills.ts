/**
 * Compatibility shim — the skill engine now lives in `src/lib/agent/skills.ts`.
 * Kept so existing imports (`@/lib/skills`) keep working.
 */
export { allSkills, enabledSkills, rankSkills, parseFrontmatter, BUILTIN_SKILLS } from "./agent/skills";
export type { Skill } from "./agent/skills";
