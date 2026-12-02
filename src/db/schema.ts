import {
  pgTable,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  serial,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export type ModelCaps = {
  vision?: boolean;
  tools?: boolean;
  reasoning?: boolean;
  json?: boolean;
  streaming?: boolean;
  image?: boolean;
  video?: boolean;
  audio?: boolean;
};

export type ModelTest = {
  at: string;
  ok: boolean;
  latencyMs?: number;
  results: Record<string, { ok: boolean; note?: string; ms?: number }>;
};

export const providers = pgTable("providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  category: text("category").notNull().default("custom"), // free-nokey | free-key | paid | local | media | custom
  description: text("description").notNull().default(""),
  website: text("website").notNull().default(""),
  keyUrl: text("key_url").notNull().default(""),
  baseUrl: text("base_url").notNull().default(""),
  apiKey: text("api_key").notNull().default(""),
  requiresKey: boolean("requires_key").notNull().default(true),
  authType: text("auth_type").notNull().default("bearer"), // bearer | header | query | none
  authHeader: text("auth_header").notNull().default("Authorization"),
  authPrefix: text("auth_prefix").notNull().default("Bearer "),
  headers: jsonb("headers").$type<Record<string, string>>().notNull().default({}),
  chatPath: text("chat_path").notNull().default("/chat/completions"),
  modelsPath: text("models_path").notNull().default("/models"),
  imagePath: text("image_path").notNull().default("/images/generations"),
  videoPath: text("video_path").notNull().default(""),
  imageAdapter: text("image_adapter").notNull().default("none"), // none | openai | pollinations | fal | replicate | generic
  videoAdapter: text("video_adapter").notNull().default("none"), // none | openai | pollinations | fal | replicate | generic
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  adapterConfig: jsonb("adapter_config").$type<Record<string, string>>().notNull().default({}),
  timeoutSec: integer("timeout_sec").notNull().default(120),
  retries: integer("retries").notNull().default(1),
  singleAttempt: boolean("single_attempt").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  builtin: boolean("builtin").notNull().default(false),
  priority: integer("priority").notNull().default(100),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const models = pgTable(
  "models",
  {
    id: serial("id").primaryKey(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    name: text("name").notNull().default(""),
    type: text("type").notNull().default("chat"), // chat | image | video | embedding | audio | other
    enabled: boolean("enabled").notNull().default(true),
    singleAttempt: boolean("single_attempt").notNull().default(false),
    contextLength: integer("context_length"),
    maxOutput: integer("max_output"),
    caps: jsonb("caps").$type<ModelCaps>().notNull().default({}),
    test: jsonb("test").$type<ModelTest | null>(),
    free: boolean("free").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("models_provider_model_idx").on(t.providerId, t.modelId)],
);

export type ComboMember = { providerId: string; modelId: string; enabled?: boolean };

export const combos = pgTable("combos", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  kind: text("kind").notNull().default("chat"), // chat | image | video
  members: jsonb("members").$type<ComboMember[]>().notNull().default([]),
  strategy: text("strategy").notNull().default("fallback"), // fallback | round-robin | random
  singleAttempt: boolean("single_attempt").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const apiKeys = pgTable("api_keys", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  key: text("key").notNull().unique(),
  enabled: boolean("enabled").notNull().default(true),
  requests: integer("requests").notNull().default(0),
  lastUsedAt: timestamp("last_used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  /** Comma separated model IDs this key may call. Empty = every model. */
  allowedModels: text("allowed_models").notNull().default(""),
  /** Comma separated model IDs this key may never call (deny list). */
  blockedModels: text("blocked_models").notNull().default(""),
  /** Requests per minute. 0 = unlimited. */
  rpmLimit: integer("rpm_limit").notNull().default(0),
  /** Tokens allowed per day. 0 = unlimited. */
  dailyTokenLimit: integer("daily_token_limit").notNull().default(0),
  /** Requests allowed per day. 0 = unlimited. */
  dailyRequestLimit: integer("daily_request_limit").notNull().default(0),
  /** Do not allow this key to reach providers that cost money. */
  freeOnly: boolean("free_only").notNull().default(false),
});

export const chats = pgTable("chats", {
  id: text("id").primaryKey(),
  title: text("title").notNull().default("New chat"),
  pinned: boolean("pinned").notNull().default(false),
  model: text("model").notNull().default(""),
  /**
   * The revision of the conversation.
   *
   * It changes when a turn is edited or regenerated. The agent's memory belongs to one
   * revision, so a new one tells the agent to start its transcript again instead of
   * continuing from something that no longer exists.
   */
  epoch: integer("epoch").notNull().default(0),
  /**
   * The project this conversation's files belong to.
   *
   * Binding the conversation to a project keeps every file the agent writes in one place,
   * instead of in a throwaway sandbox that is duplicated when the files are saved.
   */
  projectId: text("project_id").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id").notNull(),
    idx: integer("idx").notNull().default(0),
    role: text("role").notNull(),
    content: text("content").notNull().default(""),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("messages_chat_idx").on(t.chatId, t.idx)],
);

export const logs = pgTable(
  "logs",
  {
    id: serial("id").primaryKey(),
    ts: timestamp("ts").notNull().defaultNow(),
    level: text("level").notNull().default("info"), // info | warn | error | success
    source: text("source").notNull().default("system"),
    message: text("message").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown> | null>(),
  },
  (t) => [index("logs_ts_idx").on(t.ts)],
);

export const requests = pgTable(
  "requests",
  {
    id: serial("id").primaryKey(),
    ts: timestamp("ts").notNull().defaultNow(),
    endpoint: text("endpoint").notNull().default(""),
    requestedModel: text("requested_model").notNull().default(""),
    provider: text("provider").notNull().default(""),
    model: text("model").notNull().default(""),
    status: integer("status").notNull().default(200),
    ok: boolean("ok").notNull().default(true),
    latencyMs: integer("latency_ms").notNull().default(0),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    error: text("error").notNull().default(""),
    keyName: text("key_name").notNull().default(""),
  },
  (t) => [index("requests_ts_idx").on(t.ts)],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>(),
});

export const skills = pgTable("skills", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  instructions: text("instructions").notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Rolling per-provider health used by the router's circuit breaker. */
export const providerHealth = pgTable(
  "provider_health",
  {
    id: serial("id").primaryKey(),
    providerId: text("provider_id").notNull(),
    ok: integer("ok").notNull().default(0),
    fail: integer("fail").notNull().default(0),
    /** Exponential moving average of the successful latency, in ms. */
    avgLatencyMs: integer("avg_latency_ms").notNull().default(0),
    lastLatencyMs: integer("last_latency_ms").notNull().default(0),
    /** Epoch ms until which the circuit is open (0 = closed). */
    openUntil: integer("open_until").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    lastOkAt: timestamp("last_ok_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("provider_health_idx").on(t.providerId)],
);

/** Exact-request response cache for the gateway (hash of the normalised request). */
export const cacheEntries = pgTable(
  "cache_entries",
  {
    id: serial("id").primaryKey(),
    hash: text("hash").notNull().unique(),
    providerId: text("provider_id").notNull().default(""),
    model: text("model").notNull().default(""),
    body: jsonb("body").$type<Record<string, unknown>>().notNull().default({}),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    hits: integer("hits").notNull().default(0),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("cache_expires_idx").on(t.expiresAt)],
);

/** Per-key usage counters, rolled over daily. */
export const keyUsage = pgTable(
  "key_usage",
  {
    id: serial("id").primaryKey(),
    keyId: integer("key_id").notNull(),
    day: text("day").notNull(),
    requests: integer("requests").notNull().default(0),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
  },
  (t) => [uniqueIndex("key_usage_idx").on(t.keyId, t.day)],
);

export const mediaItems = pgTable(
  "media_items",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().default("image"), // image | video
    status: text("status").notNull().default("pending"), // pending | running | done | error
    prompt: text("prompt").notNull().default(""),
    requestedModel: text("requested_model").notNull().default(""),
    model: text("model").notNull().default(""),
    provider: text("provider").notNull().default(""),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    file: text("file").notNull().default(""),
    mime: text("mime").notNull().default(""),
    error: text("error").notNull().default(""),
    progress: integer("progress").notNull().default(0),
    parentId: text("parent_id").notNull().default(""),
    favorite: boolean("favorite").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [index("media_created_idx").on(t.createdAt)],
);

/**
 * Workspace projects and their files.
 *
 * On a self-hosted install the files live on disk. On a serverless platform the deployment
 * directory is read-only and every function runs in its own instance, so the workspace is kept
 * in the database instead – durable, and shared between the routes that need it.
 */

/**
 * A chat turn that runs on the server.
 *
 * The browser only watches a turn; the turn itself is a job. Each job is run in short segments
 * (one serverless invocation each). When a segment runs out of time it hands the job to the next
 * segment, so a long answer or a long agent task is never cut off by a request timeout.
 */
export const turnJobs = pgTable(
  "turn_jobs",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id").notNull().default(""),
    status: text("status").notNull().default("queued"), // queued | running | done | error | cancelled
    req: jsonb("req").$type<Record<string, unknown>>().notNull().default({}),
    token: text("token").notNull().default(""),
    segments: integer("segments").notNull().default(0),
    seq: integer("seq").notNull().default(0),
    /** How many segments in a row ended without adding any new text. */
    stalls: integer("stalls").notNull().default(0),
    leaseUntil: timestamp("lease_until"),
    finish: text("finish").notNull().default(""),
    error: text("error").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("turn_jobs_updated_idx").on(t.updatedAt)],
);

export const turnEvents = pgTable(
  "turn_events",
  {
    jobId: text("job_id").notNull(),
    seq: integer("seq").notNull(),
    ev: jsonb("ev").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex("turn_events_job_seq_idx").on(t.jobId, t.seq)],
);

export const workspaceProjects = pgTable(
  "workspace_projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().default(""),
    kind: text("kind").notNull().default("chat"), // chat | manual | media
    description: text("description").notNull().default(""),
    sessionId: text("session_id").notNull().default(""),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("workspace_projects_updated_idx").on(t.updatedAt)],
);

export const workspaceFiles = pgTable(
  "workspace_files",
  {
    id: serial("id").primaryKey(),
    /** "project:<id>", "session:<key>" or "media:<id>". */
    root: text("root").notNull(),
    /** The path inside the root, always with forward slashes. */
    path: text("path").notNull(),
    content: text("content").notNull().default(""),
    /** "utf8" or "base64" – binary files are stored base64 encoded. */
    encoding: text("encoding").notNull().default("utf8"),
    size: integer("size").notNull().default(0),
    mtime: timestamp("mtime").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workspace_files_root_path_idx").on(t.root, t.path)],
);

/**
 * The memory of an agent conversation.
 *
 * A long task does not fit in one request: the model has to be told what it already did, or it
 * starts over. This table holds that memory – the tool transcript, the plan, the todo list and
 * the project the conversation is bound to – so a conversation that is continued, retried or
 * resumed after a timeout carries on from where it stopped instead of beginning again.
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: text("id").primaryKey(),
    /** Bumped whenever the conversation is edited or regenerated – it invalidates the memory. */
    epoch: integer("epoch").notNull().default(0),
    /** The tool transcript, as an OpenAI-shaped message array. */
    transcript: text("transcript").notNull().default("[]"),
    /** The visible plan. */
    plan: text("plan").notNull().default("[]"),
    /** The structured todo list. */
    todos: text("todos").notNull().default("[]"),
    /** What the agent is trying to achieve, in its own words. */
    goal: text("goal").notNull().default(""),
    /** The project this conversation is bound to, if any. */
    projectId: text("project_id").notNull().default(""),
    /** How many tool steps the conversation has taken. */
    steps: integer("steps").notNull().default(0),
    /** How many times the context has been condensed. */
    compactions: integer("compactions").notNull().default(0),
    /** How many times a reply had to be resumed. */
    continuations: integer("continuations").notNull().default(0),
    /** The name of the folder the agent is working in. */
    workspace: text("workspace").notNull().default(""),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("agent_sessions_updated_idx").on(t.updatedAt)],
);
