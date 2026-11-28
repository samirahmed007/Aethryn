import { runChat, streamEvents, estimateTokens, completeText, RouterError, targetLabel, type Needs } from "./router";
import { getSettings, addLog, recordRequest } from "./store";
import {
  executeTool,
  agentSystemPrompt,
  toolsAsText,
  parseTextToolCalls,
  type AgentContext,
} from "./agent/execute";
import { TOOL_DEFS, allowedTools, toolDefsFor, TOOL_META } from "./agent/tools";
import { subAgent, subAgentPrompt, SUBAGENTS } from "./agent/subagents";
import { rankSkills, type Skill } from "./agent/skills";
import { webSearch, fetchUrl } from "./search";
import { estimateCost } from "./pricing";
import { listMcpTools, callTool, type McpServerConfig } from "./mcp";

export type Attachment = { name: string; type: string; size: number; kind: "image" | "text" | "archive" | "file"; dataUrl?: string; text?: string; workspacePath?: string };
export type ClientMsg = { role: "user" | "assistant"; content: string; attachments?: Attachment[] };
export type ChatReq = {
  messages: ClientMsg[];
  model: string;
  mode?: { thinking?: boolean; web?: boolean; agent?: boolean };
  options?: { temperature?: number; systemPrompt?: string; maxSteps?: number; language?: string };
};

type OAMsg = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string };
type Ev = Record<string, unknown>;

const BASE_PROMPT = `You are a world-class AI assistant inside Aethryn. Be accurate, thorough and direct. Always produce COMPLETE outputs – never truncate, never write "rest of code here" or placeholders; if the answer is very long, keep going until it is finished.
Formatting: use GitHub-flavoured Markdown. Put all code in fenced blocks with a language tag. When delivering files, give each its own fenced block and add the intended path in the fence info string, e.g. \`\`\`python path=src/app.py. For diagrams use \`\`\`mermaid. For web previews use complete self-contained \`\`\`html blocks.`;

function toOA(msgs: ClientMsg[]): OAMsg[] {
  return msgs.map((m) => {
    if (m.role === "assistant") return { role: "assistant", content: m.content.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, "").trim() || "(no text)" };
    let text = m.content;
    const parts: unknown[] = [];
    for (const a of m.attachments ?? []) {
      if (a.kind === "image" && a.dataUrl) parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
      else if (a.text != null) text += `\n\n<attachment name="${a.name}" type="${a.type || a.kind}" size="${a.size}"${a.workspacePath ? ` workspace_path="${a.workspacePath}"` : ""}>\n${a.text}\n</attachment>`;
      else if (a.workspacePath) text += `\n\n[Attached file "${a.name}" (${a.type}, ${a.size} bytes) saved in the workspace at ${a.workspacePath}]`;
      else text += `\n\n[Attached file "${a.name}" (${a.type}, ${a.size} bytes) – content not readable as text]`;
    }
    if (!parts.length) return { role: "user", content: text };
    return { role: "user", content: [{ type: "text", text }, ...parts] };
  });
}

const msgChars = (m: OAMsg) => (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
const estimate = (msgs: OAMsg[]) => estimateTokens(msgs.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n"));

async function summarizeChunks(model: string, text: string, what: string, signal?: AbortSignal): Promise<string> {
  const CH = 40000;
  if (text.length <= CH) {
    const r = await completeText(model, [
      { role: "system", content: `Condense the following ${what}. Preserve every requirement, decision, name, number, file path and all code that matters, in compact form. Output only the condensed text.` },
      { role: "user", content: text },
    ], { signal, source: "compaction", temperature: 0.1 });
    return r.text;
  }
  const out: string[] = [];
  for (let i = 0; i < text.length; i += CH) out.push(await summarizeChunks(model, text.slice(i, i + CH), what, signal));
  return out.join("\n\n");
}

async function compact(msgs: OAMsg[], budget: number, model: string, signal?: AbortSignal): Promise<OAMsg[]> {
  const sys = msgs.filter((m) => m.role === "system");
  const rest = msgs.filter((m) => m.role !== "system");
  const keepN = Math.min(4, rest.length);
  let cut = rest.length - keepN;
  while (cut > 0 && rest[cut]?.role === "tool") cut--;
  const old = rest.slice(0, cut);
  let kept = rest.slice(cut);
  const out: OAMsg[] = [...sys];
  if (old.length) {
    const transcript = old.map((m) => `${m.role.toUpperCase()}: ${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`).join("\n\n");
    const summary = await summarizeChunks(model, transcript, "earlier conversation", signal);
    out.push({ role: "user", content: `[Summary of the earlier conversation, condensed to fit the context window]\n${summary}` }, { role: "assistant", content: "Understood. I have the earlier context." });
  }
  // shrink very large remaining messages (largest first)
  kept = [...kept];
  for (let guard = 0; guard < 6 && estimate([...out, ...kept]) > budget; guard++) {
    let bi = -1;
    let bl = 0;
    kept.forEach((m, i) => {
      const l = msgChars(m);
      if (l > bl && m.role !== "system") (bl = l), (bi = i);
    });
    if (bi < 0 || bl < 6000) break;
    const m = kept[bi];
    const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    const head = text.slice(0, 3000);
    const summary = await summarizeChunks(model, text.slice(3000), "long content (keep key details)", signal);
    kept[bi] = { ...m, content: `${head}\n\n[…condensed…]\n${summary}` };
  }
  return [...out, ...kept];
}

const CONTINUE = "Continue EXACTLY from where your previous message was cut off. Do not repeat anything already written and do not add any preamble – output the very next characters.";

export async function* converse(req: ChatReq, signal?: AbortSignal): AsyncGenerator<Ev> {
  const started = Date.now();
  const st = await getSettings();
  const mode = req.mode ?? {};
  const agent = !!mode.agent;
  const pending: Ev[] = [];
  const emit = (e: Ev) => void pending.push(e);
  const flush = function* () {
    while (pending.length) yield pending.shift()!;
  };

  const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
  const hasImages = req.messages.some((m) => m.attachments?.some((a) => a.kind === "image" && a.dataUrl));
  const needs: Needs = { vision: hasImages, tools: agent };

  let sysParts = [BASE_PROMPT, `Current date: ${new Date().toUTCString()}.`];
  if (st.systemPrompt) sysParts.push(st.systemPrompt);
  if (req.options?.systemPrompt) sysParts.push(req.options.systemPrompt);
  if (req.options?.language && req.options.language !== "auto") sysParts.push(`Reply in ${req.options.language} unless the user asks otherwise.`);
  else sysParts.push("Reply in the same language the user writes in.");
  const thinkingOn = mode.thinking || st.thinkingMode;
  if (thinkingOn) sysParts.push("Thinking mode is ON: before answering, reason carefully and deeply step by step inside <think>...</think> tags (verify facts, consider edge cases, plan structure), then give the final answer after the closing tag.");

  let skills: Skill[] = [];
  let allowed = new Set<string>();
  if (agent) {
    const a = await agentSystemPrompt(st);
    skills = a.skills;
    sysParts.push(a.prompt);
    allowed = allowedTools({ shellEnabled: st.shellEnabled, networkEnabled: st.networkEnabled });
    if (!st.subAgentsEnabled) allowed.delete("spawn_agent");
    // Suggest the most relevant skills for this particular request so the model does not have to
    // guess which of the 17 skills applies.
    const ranked = rankSkills(skills, lastUser?.content ?? "", 4);
    if (ranked.length) {
      sysParts.push(
        `# Skills likely relevant to this request\n${ranked.map((r) => `- ${r.skill.name}: ${r.skill.description}`).join("\n")}\nLoad one with load_skill before starting the task it covers.`,
      );
    }
    if (st.verifyBeforeFinal) {
      sysParts.push(`# Verification requirement\nBefore your final answer, you MUST prove the task is complete: run the build/tests, list the produced files, or call the evaluate tool with the acceptance criterion. Never claim something works that you did not run.`);
    }
  }

  if (mode.web && lastUser) {
    const q = lastUser.content.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim().slice(0, 250);
    if (q) {
      yield { t: "step", id: "web", label: "Searching the web", detail: q, status: "running" };
      try {
        const r = await webSearch(q, st, 8);
        const pages = await Promise.all(r.results.slice(0, 3).map((x) => fetchUrl(x.url, 5000).then((p) => p.text, () => "")));
        yield { t: "sources", items: r.results.map((x) => ({ title: x.title, url: x.url })) };
        sysParts.push(
          `# Live web results (engine: ${r.engine}) for "${q}"\nUse them to answer accurately and cite sources inline as [n]. If they are insufficient, say so.\n` +
            r.results.map((x, i) => `[${i + 1}] ${x.title}\nURL: ${x.url}\nSnippet: ${x.snippet}${pages[i] ? `\nPage excerpt: ${pages[i].slice(0, 3500)}` : ""}`).join("\n\n"),
        );
        yield { t: "step", id: "web", label: "Searched the web", detail: `${r.results.length} results via ${r.engine}`, status: "done" };
      } catch (e) {
        yield { t: "step", id: "web", label: "Web search failed", detail: (e as Error).message, status: "error" };
        await addLog("error", "web-search", (e as Error).message, { query: q });
      }
    }
  }

  let textMode = false;
  // External MCP tools are appended to the built-in tool belt, namespaced so they can never
  // collide with a built-in tool name.
  const mcpTools = agent && allowed.has("spawn_agent") ? await listMcpTools((st.mcpServers ?? []) as McpServerConfig[]) : [];
  const mcpDefs = mcpTools.map((m) => ({
    type: "function" as const,
    function: {
      name: m.qualified,
      description: `${m.tool.name} (MCP server: ${m.cfg.name}) — ${m.tool.description}`,
      parameters: m.tool.inputSchema ?? { type: "object", properties: {} },
    },
  }));
  const toolDefs = [...toolDefsFor(allowed), ...mcpDefs];
  const buildSystem = () => ({
    role: "system",
    content: sysParts.join("\n\n") + (agent && textMode ? toolsAsText(toolDefs.map((d) => ({ name: d.function.name, description: d.function.description, parameters: d.function.parameters }))) : ""),
  });
  const convo = toOA(req.messages);
  let msgs: OAMsg[] = [buildSystem(), ...convo];

  const maxSteps = agent ? Math.max(1, req.options?.maxSteps ?? st.agentMaxSteps) : 1;
  let steps = 0;
  let conts = 0;
  let compactions = 0;
  let empty = 0;
  let lastKey = "";
  let finishReason = "stop";
  let usageIn = 0;
  let usageOut = 0;
  let outChars = 0;
  let plan: { text: string; status: string }[] = [];
  let lastLabel: ReturnType<typeof targetLabel> | null = null;
  let ctxLimit = 0;
  let lastModel = "";
  const todos: { id: number; text: string; status: string; notes?: string }[] = [];

  /* ---------------------------------------------------------------- */
  /*  Sub-agent runner (Claude Code `Task` equivalent)                  */
  /* ---------------------------------------------------------------- */
  const runSubAgent = async (
    task: string,
    agentId: string,
    modelOverride?: string,
    maxStepsOverride?: number,
  ): Promise<{ ok: boolean; output: string }> => {
    const spec = subAgent(agentId) ?? subAgent("general")!;
    // Prefer the provider that is already working for the parent turn – it is proven to be
    // reachable and it avoids burning a second provider quota on the same free tier.
    const subModel = modelOverride || (lastLabel ? `${lastLabel.provider}::${lastLabel.model}` : req.model);
    const subAllowed = new Set(spec.tools.filter((t) => allowed.has(t) || t === "read_context" || t === "evaluate"));
    const subDefs = toolDefsFor(subAllowed);
    const limit = Math.min(maxStepsOverride ?? spec.maxSteps, 30);
    const subMsgs: OAMsg[] = [
      { role: "system", content: subAgentPrompt(spec) },
      { role: "user", content: task },
    ];
    let subText = "";
    let subTools = 0;
    const subCtx: AgentContext = {
      settings: st,
      skills,
      signal,
      emit,
      spawn: st.subAgentsEnabled ? runSubAgent : undefined,
    };
    for (let i = 0; i < limit; i++) {
      if (signal?.aborted) return { ok: false, output: "Cancelled." };
      let run;
      try {
        run = await runChat(subModel, { messages: subMsgs, ...(subDefs.length ? { tools: subDefs, tool_choice: "auto" } : {}) }, {
          stream: false,
          signal,
          needs: { tools: subDefs.length > 0 },
          source: `subagent:${spec.id}`,
          thinking: thinkingOn,
        });
      } catch (e) {
        return { ok: false, output: `Sub-agent failed: ${(e as Error).message}` };
      }
      const raw = await run.res.text();
      let j: any = {};
      try {
        j = JSON.parse(raw);
      } catch {
        return { ok: false, output: "Sub-agent returned a non-JSON response." };
      }
      const choice = j?.choices?.[0]?.message ?? {};
      subText = String(choice.content ?? "");
      const calls = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
      if (!calls.length) {
        if (!subText.trim() && i < limit - 1) {
          subMsgs.push({ role: "assistant", content: subText || "(empty)" }, { role: "user", content: "Return your final result now." });
          continue;
        }
        return { ok: true, output: subText || "(the sub-agent produced no output)" };
      }
      subTools++;
      const toolMsgs: OAMsg[] = [];
      const results: string[] = [];
      for (const c of calls) {
        let args: Record<string, unknown> = {};
        try {
          args = c.function?.arguments ? JSON.parse(c.function.arguments) : {};
        } catch {
          args = {};
        }
        const res = await executeTool(c.function?.name, args, subCtx);
        toolMsgs.push({ role: "tool", tool_call_id: c.id ?? `sub_${subTools}`, content: res.output });
        results.push(`<tool_result name="${c.function?.name}">\n${res.output}\n</tool_result>`);
      }
      subMsgs.push(
        { role: "assistant", content: subText || null, tool_calls: calls.map((c: any) => ({ id: c.id, type: "function", function: { name: c.function?.name, arguments: c.function?.arguments || "{}" } })) },
        ...toolMsgs,
      );
      if (subTools >= limit) {
        subMsgs.push({ role: "user", content: "You have used all your steps. Return your final result now." });
      }
    }
    return { ok: true, output: subText || "(the sub-agent ran out of steps)" };
  };

  const inspect = async (what: string): Promise<string> => {
    switch (what) {
      case "plan":
        return plan.length ? plan.map((p) => `[${p.status}] ${p.text}`).join("\n") : "No plan yet — call update_plan first.";
      case "files": {
        const { tree } = await import("./workspace");
        const t = tree("", 2);
        return t.map((n) => (n.type === "dir" ? `${n.name}/` : `${n.name} (${n.size}b)`)).join("\n") || "(empty workspace)";
      }
      case "processes": {
        const { bgList } = await import("./workspace");
        const ps = bgList();
        return ps.length ? ps.map((p) => `${p.id} ${p.running ? "running" : "exited"} · ${p.command}`).join("\n") : "No background processes.";
      }
      case "budget":
        return `step ${steps}/${maxSteps} · continuations ${conts}/${st.maxContinuations} · compactions ${compactions} · tools allowed: ${[...allowed].join(", ")}`;
      case "history":
        return msgs.map((m) => `${m.role}: ${typeof m.content === "string" ? m.content.slice(0, 400) : "[structured]"}`).join("\n---\n");
      default:
        return "Unknown context key. Use plan | files | processes | budget | history.";
    }
  };

  const searchConversation = (query: string): string => {
    const q = query.toLowerCase();
    const hits = msgs
      .map((m, i) => ({ i, m, text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }))
      .filter((x) => x.text.toLowerCase().includes(q));
    if (!hits.length) return "No matches in the conversation.";
    return hits.slice(-20).map((h) => `#${h.i} ${h.m.role}: ${h.text.slice(0, 500)}`).join("\n\n");
  };

  try {
    for (;;) {
      if (signal?.aborted) {
        finishReason = "aborted";
        break;
      }
      // proactive compaction
      if (ctxLimit && estimate(msgs) > ctxLimit * 0.85 && compactions < 4) {
        yield { t: "notice", level: "info", message: "Context is close to the model limit – condensing earlier content so the task can continue…" };
        msgs = await compact(msgs, Math.floor(ctxLimit * 0.55), req.model, signal);
        compactions++;
      }
      const body: Record<string, unknown> = { messages: msgs };
      if (req.options?.temperature != null) body.temperature = req.options.temperature;
      if (agent && !textMode && toolDefs.length) {
        body.tools = toolDefs;
        body.tool_choice = "auto";
      }
      let run;
      try {
        run = await runChat(req.model, body, {
          stream: true,
          signal,
          needs,
          source: "playground",
          thinking: thinkingOn,
          onWait: (sec) => emit({ t: "notice", level: "warn", message: `Providers are rate-limited – waiting ${sec}s, then retrying automatically…` }),
          onFallback: (f, next) => emit({ t: "notice", level: "warn", message: `${f.providerName} · ${f.model} failed (${f.reason.slice(0, 160)})${next ? ` → trying ${next.provider.name} · ${next.modelId}` : ""}` }),
        });
      } catch (e) {
        const re = e as RouterError;
        yield* flush();
        const f = re.failures ?? [];
        if (re.status === 413 || (f.length && f.every((x) => x.kind === "context" || x.kind === "skipped") && f.some((x) => x.kind === "context"))) {
          if (compactions < 4) {
            yield { t: "notice", level: "warn", message: "The conversation exceeds the context window – condensing and retrying automatically…" };
            const budget = Math.max(2000, Math.floor(estimate(msgs) * 0.5));
            msgs = await compact(msgs, budget, req.model, signal);
            compactions++;
            continue;
          }
        }
        if (agent && !textMode && f.some((x) => x.kind === "tools" || x.kind === "badrequest")) {
          textMode = true;
          msgs[0] = buildSystem();
          yield { t: "notice", level: "warn", message: "Selected model rejected native tool-calling – switching to the text tool protocol." };
          continue;
        }
        const reasons = f.map((x) => ({ provider: x.providerName, model: x.model, kind: x.kind, status: x.status, reason: x.reason }));
        yield { t: "error", message: re.message, reasons };
        await recordRequest({ endpoint: "playground", requestedModel: req.model, ok: false, status: re.status, error: re.message, latencyMs: Date.now() - started });
        return;
      }
      yield* flush();
      const lab = targetLabel(run.target);
      const key = lab.provider + "::" + lab.model;
      ctxLimit = run.target.row?.contextLength ?? 0;
      lastModel = lab.model;
      if (key !== lastKey) {
        lastKey = key;
        lastLabel = lab;
        yield { t: "start", ...lab, requested: req.model, via: run.plan.via };
      }

      let acc = "";
      let reason = "";
      const calls = new Map<number, { id: string; name: string; args: string }>();
      let broke = false;
      try {
        for await (const ev of streamEvents(run.res)) {
          if (ev.type === "text") {
            acc += ev.d;
            outChars += ev.d.length;
            yield { t: "text", d: ev.d };
          } else if (ev.type === "think") {
            outChars += ev.d.length;
            yield { t: "think", d: ev.d };
          } else if (ev.type === "tool") {
            const c = calls.get(ev.index) ?? { id: "", name: "", args: "" };
            if (ev.id) c.id = ev.id;
            if (ev.name) c.name += ev.name;
            if (ev.args) c.args += ev.args;
            calls.set(ev.index, c);
          } else if (ev.type === "finish") reason = ev.reason;
          else if (ev.type === "usage") {
            usageIn += ev.prompt;
            usageOut += ev.completion;
          }
          if (signal?.aborted) break;
        }
      } catch (e) {
        if (signal?.aborted) {
          finishReason = "aborted";
          break;
        }
        broke = true;
        await addLog("warn", "playground", `Stream interrupted on ${lab.providerName} · ${lab.model}: ${(e as Error).message}`, { provider: lab.provider, model: lab.model });
        yield { t: "notice", level: "warn", message: `Stream interrupted (${(e as Error).message}). Resuming automatically…` };
      }
      if (signal?.aborted) {
        finishReason = "aborted";
        break;
      }

      // text-protocol tool calls
      let textCalls: { name: string; args: Record<string, unknown> }[] = [];
      if (agent && calls.size === 0 && /<tool_call>/.test(acc)) textCalls = parseTextToolCalls(acc).calls;

      const nativeCalls = [...calls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c], i) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}` }))
        .filter((c) => c.name && allowed.has(c.name));

      if (agent && (nativeCalls.length || textCalls.length)) {
        steps++;
        const toolMsgs: OAMsg[] = [];
        const results: string[] = [];
        const ctx: AgentContext = {
          settings: st,
          skills,
          signal,
          emit,
          onPlan: (items) => (plan = items),
          spawn: st.subAgentsEnabled ? runSubAgent : undefined,
          inspect,
          searchConversation,
          todos,
        };
        const list = nativeCalls.length
          ? nativeCalls.map((c) => ({ id: c.id, name: c.name, raw: c.args }))
          : textCalls.map((c, i) => ({ id: `tc_${steps}_${i}`, name: c.name, raw: JSON.stringify(c.args) }));

        // Split the batch into a parallel-safe group and a serial group.
        const parallelNames = new Set(list.filter((c) => TOOL_META[c.name]?.parallel).map((c) => c.id));
        const serial = list.filter((c) => !parallelNames.has(c.id));
        const parallel = list.filter((c) => parallelNames.has(c.id));

        const execOne = async (c: { id: string; name: string; raw: string }): Promise<{ c: { id: string; name: string; raw: string }; res: { ok: boolean; output: string } }> => {
          let args: Record<string, unknown> = {};
          let parseErr = "";
          try {
            args = c.raw ? JSON.parse(c.raw) : {};
          } catch {
            parseErr = reason === "length"
              ? "Tool arguments were cut off because the output limit was reached. Retry with a much smaller chunk (use append=true for files)."
              : "Tool arguments were not valid JSON.";
          }
          emit({ t: "tool", id: c.id, name: c.name, args: parseErr ? { _raw: c.raw.slice(0, 500) } : args, status: "running" });
          let res: { ok: boolean; output: string };
          if (parseErr) res = { ok: false, output: parseErr };
          else if (c.name.startsWith("mcp__")) {
            // Route an MCP-namespaced call to its server.
            const m = mcpTools.find((x) => x.qualified === c.name);
            res = m
              ? await callTool(m.cfg, m.tool.name, args)
              : { ok: false, output: `MCP tool '${c.name}' is no longer connected.` };
          } else {
            res = await executeTool(c.name, args, ctx);
          }
          emit({ t: "tool_result", id: c.id, name: c.name, ok: res.ok, output: res.output.slice(0, 6000), length: res.output.length });
          if (!res.ok) await addLog("warn", "agent", `Tool ${c.name} failed: ${res.output.slice(0, 300)}`, { args });
          return { c, res };
        };

        const executed: { c: { id: string; name: string; raw: string }; res: { ok: boolean; output: string } }[] = [];
        for (const c of serial) {
          executed.push(await execOne(c));
          yield* flush();
        }
        if (parallel.length) {
          const settled = await Promise.all(parallel.map(async (c) => await execOne(c)));
          executed.push(...settled);
          yield* flush();
        }

        for (const { c, res } of executed) {
          toolMsgs.push({ role: "tool", tool_call_id: c.id, content: res.output });
          results.push(`<tool_result name="${c.name}">\n${res.output}\n</tool_result>`);
        }
        if (nativeCalls.length) {
          msgs.push({ role: "assistant", content: acc || null, tool_calls: nativeCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args || "{}" } })) }, ...toolMsgs);
        } else {
          msgs.push({ role: "assistant", content: acc }, { role: "user", content: results.join("\n\n") });
        }
        if (steps >= maxSteps) {
          yield { t: "notice", level: "warn", message: `Reached the step limit (${maxSteps}). Send "continue" to keep going.` };
          finishReason = "step_limit";
          break;
        }
        continue;
      }

      if (reason === "length" || broke) {
        if (conts >= st.maxContinuations) {
          yield { t: "notice", level: "warn", message: "Reached the auto-continue limit. Press Continue to resume." };
          finishReason = "length";
          break;
        }
        conts++;
        yield { t: "notice", level: "info", message: `Output limit reached – continuing automatically (${conts})…`, transient: true };
        msgs.push({ role: "assistant", content: acc || "(…)" }, { role: "user", content: CONTINUE });
        continue;
      }

      if (!acc.trim() && !outChars) {
        if (empty++ < 2) {
          yield { t: "notice", level: "warn", message: "Model returned an empty response – retrying…" };
          continue;
        }
        yield { t: "error", message: "The model returned an empty response repeatedly.", reasons: [] };
        return;
      }
      if (agent && !acc.trim() && steps > 0) {
        msgs.push({ role: "user", content: "Provide your final answer now: summarise what was done, where the files are, and how to verify." });
        if (empty++ < 3) continue;
      }

      // Optional verification pass: the agent must prove the work before finishing.
      if (agent && st.verifyBeforeFinal && steps > 0 && !textMode && !broke && reason !== "length") {
        yield { t: "step", id: "verify", label: "Verifying the result", detail: "asking an independent verifier to check the work", status: "running" };
        const v = await runSubAgent(
          `Verify the following task was completed correctly and completely.\n\nTASK:\n${lastUser?.content ?? ""}\n\nAGENT'S ANSWER:\n${acc.slice(0, 6000)}\n\nCheck the workspace and run commands if useful. Report PASS/FAIL per criterion and any concrete gaps.`,
          "verify",
        );
        yield { t: "step", id: "verify", label: v.ok ? "Verification finished" : "Verification failed", detail: v.output.slice(0, 400), status: v.ok ? "done" : "error" };
        yield { t: "verification", output: v.output.slice(0, 8000), ok: v.ok };
        if (!v.ok) {
          msgs.push({ role: "user", content: `The verifier reported problems:\n${v.output}\n\nFix them, then give the final answer.` });
          if (steps < maxSteps) {
            steps++;
            continue;
          }
        }
      }

      finishReason = reason || "stop";
      break;
    }
  } catch (e) {
    yield* flush();
    const msg = (e as Error).message;
    await addLog("error", "playground", `Conversation failed: ${msg}`, { model: req.model });
    yield { t: "error", message: msg, reasons: [] };
    return;
  }
  yield* flush();
  const pt = usageIn || estimate(msgs);
  const ct = usageOut || Math.ceil(outChars / 3.6);
  const cost = estimateCost(lastModel || req.model, pt, ct);
  await recordRequest({ endpoint: "playground", requestedModel: req.model, provider: lastLabel?.providerName, model: lastLabel?.model, ok: true, latencyMs: Date.now() - started, promptTokens: pt, completionTokens: ct });
  yield {
    t: "done",
    finish: finishReason,
    ms: Date.now() - started,
    promptTokens: pt,
    completionTokens: ct,
    cost,
    steps,
    continuations: conts,
    plan,
  };
}
