/**
 * Built-in MCP server presets.
 *
 * Aethryn ships with a catalogue of well-known Model Context Protocol servers that can be
 * switched on and off with a single click. Every preset below is free to use and needs no
 * account – the ones that do need a credential say so, and the UI asks for it.
 *
 * The stdio servers are launched with `npx`, so Node.js must be available on the machine that
 * runs Aethryn. The first launch downloads the package, which is why connecting can take a
 * moment.
 */

import type { McpServerConfig } from "./mcp";

export type McpPreset = {
  id: string;
  name: string;
  description: string;
  /** The tools the server is expected to expose – shown in the UI before connecting. */
  tools: string[];
  /** True when the server works without any credential. */
  free: boolean;
  /** Set when the server needs an API token, and the environment variable it reads. */
  keyEnv?: string;
  keyUrl?: string;
  /** A tag used to group the presets in the UI. */
  category: "knowledge" | "filesystem" | "developer" | "productivity";
  config: Omit<McpServerConfig, "id" | "name" | "enabled">;
};

export const MCP_PRESETS: McpPreset[] = [
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    description: "Structured, step-by-step reasoning. Gives the agent a scratchpad for multi-stage thinking.",
    tools: ["sequentialthinking"],
    free: true,
    category: "developer",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-sequential-thinking"], timeoutMs: 120_000 },
  },
  {
    id: "filesystem",
    name: "Filesystem",
    description: "Read, write and search files in a folder you choose. Scoped to the directory it is started with.",
    tools: ["read_file", "write_file", "list_directory", "search_files", "move_file", "directory_tree"],
    free: true,
    category: "filesystem",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:/AethrynWorkspace"], timeoutMs: 120_000 },
  },
  {
    id: "memory",
    name: "Memory",
    description: "A knowledge graph the agent can write into and recall later. Useful for long-running projects.",
    tools: ["create_entities", "create_relations", "add_observations", "read_graph", "search_nodes", "open_nodes"],
    free: true,
    category: "knowledge",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"], timeoutMs: 120_000 },
  },
  {
    id: "everything",
    name: "Everything (reference)",
    description: "The MCP reference server. Exercises every part of the protocol and is handy for testing your setup.",
    tools: ["echo", "add", "longRunningOperation", "sampleLLM", "getTinyImage"],
    free: true,
    category: "developer",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"], timeoutMs: 120_000 },
  },
  {
    id: "git",
    name: "Git",
    description: "Read the repository history, inspect branches and diffs without leaving the conversation.",
    tools: ["git_status", "git_log", "git_diff", "git_show", "git_branch"],
    free: true,
    category: "developer",
    config: { transport: "stdio", command: "npx", args: ["-y", "mcp-git", "--repository", "C:/AethrynWorkspace"], timeoutMs: 120_000 },
  },
  {
    id: "context7",
    name: "Context7",
    description: "Up-to-date documentation for popular libraries, pulled from the source and kept in sync.",
    tools: ["resolve-library-id", "get-library-docs"],
    free: true,
    category: "knowledge",
    config: { transport: "http", url: "https://mcp.context7.com/mcp", headers: { "Accept": "application/json, text/event-stream" }, timeoutMs: 30_000 },
  },
  {
    id: "duckduckgo",
    name: "DuckDuckGo Search",
    description: "Keyless web search for the agent. Good fallback when no search API key is configured.",
    tools: ["search", "fetch"],
    free: true,
    category: "knowledge",
    config: { transport: "stdio", command: "npx", args: ["-y", "duckduckgo-mcp-server"], timeoutMs: 120_000 },
  },
  {
    id: "github",
    name: "GitHub",
    description: "Issues, pull requests and repository contents. Needs a personal access token.",
    tools: ["search_issues", "create_issue", "list_pull_requests", "get_file_contents"],
    free: false,
    keyEnv: "GITHUB_TOKEN",
    keyUrl: "https://github.com/settings/personal-access-tokens",
    category: "developer",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: "" }, timeoutMs: 120_000 },
  },
  {
    id: "brave-search",
    name: "Brave Search",
    description: "Independent web search with a generous free tier. Needs a Brave API key.",
    tools: ["brave_web_search", "brave_local_search"],
    free: false,
    keyEnv: "BRAVE_API_KEY",
    keyUrl: "https://brave.com/search/api/",
    category: "knowledge",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-brave-search"], env: { BRAVE_API_KEY: "" }, timeoutMs: 120_000 },
  },
  {
    id: "deepwiki",
    name: "DeepWiki",
    description: "Ask anything about any public GitHub repository and get an answer grounded in that codebase. Runs over HTTP, so it also works on a serverless host.",
    tools: ["ask_wiki_question", "read_wiki_structure", "read_wiki_contents"],
    free: true,
    category: "knowledge",
    config: { transport: "http", url: "https://mcp.deepwiki.com/mcp", timeoutMs: 60_000 },
  },
  {
    id: "playwright",
    name: "Playwright",
    description: "Drive a real browser: open pages, click, fill forms and take screenshots. Downloads Chromium on first run.",
    tools: ["browser_navigate", "browser_click", "browser_type", "browser_screenshot"],
    free: true,
    category: "developer",
    config: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-puppeteer"], timeoutMs: 180_000 },
  },
];

export const MCP_PRESET_CATEGORY_LABEL: Record<McpPreset["category"], string> = {
  knowledge: "Knowledge & search",
  filesystem: "Files & workspace",
  developer: "Developer tools",
  productivity: "Productivity",
};

export function getPreset(id: string): McpPreset | undefined {
  return MCP_PRESETS.find((p) => p.id === id);
}

/**
 * Turn a preset into a server configuration.
 *
 * `token` is the user's credential for presets that need one – it is written into the server's
 * environment, never into the model prompt.
 */
export function presetToConfig(preset: McpPreset, token = "", extra?: Record<string, string>): McpServerConfig {
  const env = { ...(preset.config.env ?? {}) };
  if (preset.keyEnv) env[preset.keyEnv] = token;
  for (const [k, v] of Object.entries(extra ?? {})) env[k] = v;
  return {
    id: preset.id,
    name: preset.name,
    transport: preset.config.transport,
    url: preset.config.url,
    command: preset.config.command,
    args: preset.config.args,
    env: Object.keys(env).length ? env : undefined,
    headers: preset.config.headers,
    timeoutMs: preset.config.timeoutMs,
    enabled: true,
  };
}
