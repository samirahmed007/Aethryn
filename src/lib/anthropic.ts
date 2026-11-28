import { streamEvents } from "./router";

type AnyObj = Record<string, any>;

const textOf = (c: unknown): string => {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b: AnyObj) => (b?.type === "text" ? b.text : typeof b === "string" ? b : "")).join("\n");
  return "";
};

export function anthropicToOpenAI(body: AnyObj): AnyObj {
  const messages: AnyObj[] = [];
  const sys = body.system;
  if (sys) messages.push({ role: "system", content: textOf(sys) });
  for (const m of body.messages ?? []) {
    if (typeof m.content === "string") {
      messages.push({ role: m.role, content: m.content });
      continue;
    }
    const blocks: AnyObj[] = Array.isArray(m.content) ? m.content : [];
    if (m.role === "assistant") {
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
      const think = blocks.filter((b) => b.type === "thinking").map((b) => b.thinking ?? b.text ?? "").join("");
      const calls = blocks
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      const msg: AnyObj = { role: "assistant", content: text || (calls.length ? null : "") };
      if (think) msg.reasoning_content = think;
      if (calls.length) msg.tool_calls = calls;
      messages.push(msg);
    } else {
      const parts: AnyObj[] = [];
      for (const b of blocks) {
        if (b.type === "tool_result") {
          messages.push({ role: "tool", tool_call_id: b.tool_use_id, content: textOf(b.content) || (b.is_error ? "Error" : "OK") });
        } else if (b.type === "text") parts.push({ type: "text", text: b.text });
        else if (b.type === "thinking") continue;
        else if (b.type === "image") {
          const s = b.source ?? {};
          const url = s.type === "base64" ? `data:${s.media_type};base64,${s.data}` : s.url;
          if (url) parts.push({ type: "image_url", image_url: { url } });
        }
      }
      if (parts.length) messages.push({ role: "user", content: parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts });
    }
  }
  const out: AnyObj = { messages };
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.stop_sequences?.length) out.stop = body.stop_sequences;
  // Extended thinking → the Aethryn router's thinking flag (GLM, DeepSeek-R, o-series…).
  if (body.thinking?.type === "enabled") out.__aethrynThinking = true;
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools.map((t: AnyObj) => ({ type: "function", function: { name: t.name, description: t.description ?? "", parameters: t.input_schema ?? { type: "object", properties: {} } } }));
    const tc = body.tool_choice;
    if (tc?.type === "any") out.tool_choice = "required";
    else if (tc?.type === "tool") out.tool_choice = { type: "function", function: { name: tc.name } };
    else if (tc?.type === "none") out.tool_choice = "none";
    else out.tool_choice = "auto";
  }
  return out;
}

const stopMap = (r: string) => (r === "length" ? "max_tokens" : r === "tool_calls" || r === "function_call" ? "tool_use" : "end_turn");

export function openAIToAnthropic(j: AnyObj, model: string): AnyObj {
  const m = j?.choices?.[0]?.message ?? {};
  const content: AnyObj[] = [];
  const raw = String(m.content ?? "");
  const think = String(m.reasoning_content ?? m.reasoning ?? "");
  const text = raw.replace(/<think>[\s\S]*?<\/think>/g, "");
  if (think) content.push({ type: "thinking", thinking: think, signature: "" });
  if (text) content.push({ type: "text", text });
  for (const tc of m.tool_calls ?? []) {
    let input: unknown = {};
    try {
      input = JSON.parse(tc.function?.arguments || "{}");
    } catch { /* */ }
    content.push({ type: "tool_use", id: tc.id ?? "toolu_" + Math.random().toString(36).slice(2, 12), name: tc.function?.name, input });
  }
  if (!content.length) content.push({ type: "text", text: "" });
  return {
    id: "msg_" + Math.random().toString(36).slice(2, 14),
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: m.tool_calls?.length ? "tool_use" : stopMap(j?.choices?.[0]?.finish_reason ?? "stop"),
    stop_sequence: null,
    usage: {
      input_tokens: j?.usage?.prompt_tokens ?? 0,
      output_tokens: j?.usage?.completion_tokens ?? 0,
      cache_read_input_tokens: j?.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      cache_creation_input_tokens: 0,
    },
  };
}

export function anthropicStream(upstream: Response, model: string, inputTokens: number, onDone?: (o: { out: number }) => void): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    async start(ctrl) {
      const send = (event: string, data: AnyObj) => ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`));
      let idx = -1;
      let textOpen = false;
      let thinkOpen = false;
      const tools = new Map<number, { block: number; started: boolean; buf: string; id?: string; name?: string }>();
      let finish = "stop";
      let outChars = 0;
      send("message_start", { message: { id: "msg_" + Math.random().toString(36).slice(2, 14), type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 1 } } });
      const closeText = () => {
        if (textOpen) {
          send("content_block_stop", { index: idx });
          textOpen = false;
        }
      };
      const closeThink = () => {
        if (thinkOpen) {
          send("content_block_stop", { index: idx });
          thinkOpen = false;
        }
      };
      try {
        for await (const ev of streamEvents(upstream)) {
          if (ev.type === "think") {
            if (!thinkOpen) {
              closeText();
              idx++;
              send("content_block_start", { index: idx, content_block: { type: "thinking", thinking: "" } });
              thinkOpen = true;
            }
            outChars += ev.d.length;
            send("content_block_delta", { index: idx, delta: { type: "thinking_delta", thinking: ev.d } });
          } else if (ev.type === "text") {
            if (!textOpen) {
              closeThink();
              idx++;
              send("content_block_start", { index: idx, content_block: { type: "text", text: "" } });
              textOpen = true;
            }
            outChars += ev.d.length;
            send("content_block_delta", { index: idx, delta: { type: "text_delta", text: ev.d } });
          } else if (ev.type === "tool") {
            let t = tools.get(ev.index);
            if (!t) {
              t = { block: -1, started: false, buf: "" };
              tools.set(ev.index, t);
            }
            if (ev.id) t.id = ev.id;
            if (ev.name) t.name = ev.name;
            if (ev.args) t.buf += ev.args;
            if (!t.started && t.name) {
              closeText();
              closeThink();
              idx++;
              t.block = idx;
              t.started = true;
              send("content_block_start", { index: idx, content_block: { type: "tool_use", id: t.id ?? "toolu_" + Math.random().toString(36).slice(2, 12), name: t.name, input: {} } });
              if (t.buf) send("content_block_delta", { index: t.block, delta: { type: "input_json_delta", partial_json: t.buf } });
            } else if (t.started && ev.args) {
              send("content_block_delta", { index: t.block, delta: { type: "input_json_delta", partial_json: ev.args } });
            }
            outChars += ev.args?.length ?? 0;
          } else if (ev.type === "finish") finish = ev.reason;
        }
      } catch (e) {
        closeText();
        closeThink();
        send("error", { error: { type: "api_error", message: (e as Error).message } });
        ctrl.close();
        return;
      }
      closeText();
      closeThink();
      for (const t of tools.values()) if (t.started) send("content_block_stop", { index: t.block });
      if (idx < 0) {
        send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        send("content_block_stop", { index: 0 });
      }
      const out = Math.ceil(outChars / 3.6);
      send("message_delta", { delta: { stop_reason: tools.size ? "tool_use" : stopMap(finish), stop_sequence: null }, usage: { output_tokens: out } });
      send("message_stop", {});
      onDone?.({ out });
      ctrl.close();
    },
  });
}
