"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, Bot, Brain, Check, FolderOpen, Files, GitCompare, Globe, Menu, Mic, MicOff, MessageSquarePlus, Paperclip, Pencil, Pin, Plus, Search as SearchIcon, SlidersHorizontal, Sparkles, Square, Trash2, X, Download, Languages, Code2, FileSearch, Rocket } from "lucide-react";
import { SelectChevron } from "./icons";
import { useApp } from "./AppData";
import { ModelPicker } from "./ModelPicker";
import { AttachmentChip, MessageView, mdToPlain, type Attachment, type Msg, type ToolCall } from "./PlaygroundParts";
import { PatchApproval, SessionFilesPanel, type SessionPatch } from "./SessionFiles";
import { WorkspaceDock, type DockRoot } from "./WorkspaceDock";
import { SaveFilesModal } from "./SaveFiles";
import { PanelToggle, SearchBox, Spinner, Toggle, cx, useDragResize, useToast } from "./ui";
import { extractCodeBlocks, extFor } from "./Markdown";
import { api, clientLog, downloadBlob, useLocalStorage } from "@/lib/client";
import { processFile } from "@/lib/attach";
import { describeFiles, extractFiles } from "@/lib/file-extract";
import type { Chat } from "@/lib/types";

const LANGS: [string, string][] = [["auto", "Auto-detect"], ["en-US", "English"], ["bn-BD", "বাংলা (Bengali)"], ["hi-IN", "हिन्दी (Hindi)"], ["ur-PK", "اردو (Urdu)"], ["ar-SA", "العربية (Arabic)"], ["es-ES", "Español"], ["fr-FR", "Français"], ["de-DE", "Deutsch"], ["pt-BR", "Português"], ["it-IT", "Italiano"], ["ru-RU", "Русский"], ["tr-TR", "Türkçe"], ["zh-CN", "中文"], ["ja-JP", "日本語"], ["ko-KR", "한국어"], ["id-ID", "Indonesia"], ["vi-VN", "Tiếng Việt"], ["th-TH", "ไทย"], ["ta-IN", "தமிழ்"], ["nl-NL", "Nederlands"]];
const uid = () => crypto.randomUUID();

function detectLang(t: string) {
  if (/[\u0980-\u09FF]/.test(t)) return "bn-BD";
  if (/[\u0600-\u06FF]/.test(t)) return "ar-SA";
  if (/[\u0900-\u097F]/.test(t)) return "hi-IN";
  if (/[\u3040-\u30FF]/.test(t)) return "ja-JP";
  if (/[\uAC00-\uD7AF]/.test(t)) return "ko-KR";
  if (/[\u4E00-\u9FFF]/.test(t)) return "zh-CN";
  if (/[\u0400-\u04FF]/.test(t)) return "ru-RU";
  if (/[\u0E00-\u0E7F]/.test(t)) return "th-TH";
  if (/[\u0B80-\u0BFF]/.test(t)) return "ta-IN";
  return "en-US";
}

const SUGGESTIONS = [
  { i: Rocket, t: "Build & ship a project", d: "Create a complete landing page and give me a ZIP", p: "Build a modern, responsive single-page landing site for a coffee roastery (HTML/CSS/JS), test it, and give me the project as a ZIP.", agent: true },
  { i: FileSearch, t: "Research with sources", d: "Web-grounded answer with citations", p: "What are the most important AI developments this month? Summarise with sources.", web: true },
  { i: Code2, t: "Write production code", d: "Complete implementation with tests", p: "Write a TypeScript LRU cache with TTL support, full unit tests and usage docs." },
  { i: Brain, t: "Think it through", d: "Deep reasoning on a hard problem", p: "Design a rate limiter for a multi-region API. Compare algorithms and recommend one with trade-offs.", thinking: true },
];

export function Playground() {
  const { settings, loaded } = useApp();
  const toast = useToast();
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState<string>("");
  const [title, setTitle] = useState("New chat");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [model, setModel] = useLocalStorage("aeth.pg.model", "");
  const [modes, setModes] = useLocalStorage("aeth.pg.modes", { thinking: false, web: false, agent: false });
  const [opts, setOpts] = useLocalStorage("aeth.pg.opts", { temperature: -1, systemPrompt: "", language: "auto" });
  const [input, setInput] = useState("");
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [busyFiles, setBusyFiles] = useState(0);
  const [streaming, setStreaming] = useState(false);
  const [histOpen, setHistOpen] = useLocalStorage("aeth.pg.hist", true);
  const [histW, setHistW] = useLocalStorage("aeth.pg.histw", 300);
  const [drawer, setDrawer] = useState(false);
  const [q, setQ] = useState("");
  const [plus, setPlus] = useState(false);
  const [optOpen, setOptOpen] = useState(false);
  const [drag, setDrag] = useState(false);
  const [showDown, setShowDown] = useState(false);
  const [showUp, setShowUp] = useState(false);
  const [speakingId, setSpeakingId] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceLang, setVoiceLang] = useLocalStorage("aeth.pg.vlang", "auto");
  const [langMenu, setLangMenu] = useState(false);
  const [renaming, setRenaming] = useState("");
  const [filesOpen, setFilesOpen] = useState(false);
  const [patchOpen, setPatchOpen] = useState<SessionPatch | null>(null);
  const [dockOpen, setDockOpen] = useLocalStorage("aeth.dock.open", false);
  const [dockWidth, setDockWidth] = useLocalStorage("aeth.dock.w", 520);
  const [dockRoot, setDockRoot] = useState<DockRoot | null>(null);
  const [savedProject, setSavedProject] = useState<{ id: string; name: string } | null>(null);
  /** The project this conversation is bound to - one folder for all of its work. */
  const [projectId, setProjectId] = useState("");
  /** The revision of the conversation. It changes when a turn is edited or regenerated. */
  const epochRef = useRef(0);
  const [saveSheet, setSaveSheet] = useState<{ key: number; content: string; title: string } | null>(null);
  const [savingFiles, setSavingFiles] = useState(false);

  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const abort = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const msgsRef = useRef<Msg[]>([]);
  const titleRef = useRef("New chat");
  const chatIdRef = useRef("");
  const modelRef = useRef("");
  const voice = useRef<{ sr?: { stop: () => void }; mr?: MediaRecorder; chunks: Blob[]; base: string; text: string }>({ chunks: [], base: "", text: "" });
  msgsRef.current = messages;
  titleRef.current = title;
  chatIdRef.current = chatId;
  const effModel = model || settings?.defaultModel || "auto";
  modelRef.current = effModel;

  const loadChats = useCallback(async (query = "") => {
    try { setChats(await api<Chat[]>(`/api/chats${query ? `?q=${encodeURIComponent(query)}` : ""}`, { quiet: true })); } catch { /* */ }
  }, []);
  useEffect(() => { const t = setTimeout(() => loadChats(q), q ? 250 : 0); return () => clearTimeout(t); }, [q, loadChats]);

  const newChat = useCallback(() => {
    if (streaming) abort.current?.abort();
    const id = uid();
    setChatId(id);
    setTitle("New chat");
    epochRef.current = 0;
    setProjectId("");
    setMessages([]);
    setInput("");
    setAtts([]);
    localStorage.setItem("aeth.pg.last", id);
    setDrawer(false);
    setTimeout(() => taRef.current?.focus(), 50);
  }, [streaming]);

  useEffect(() => {
    if (!loaded) return;
    const last = localStorage.getItem("aeth.pg.last");
    if (last) {
      api<{ chat: Chat; messages: Msg[] }>(`/api/chats/${last}`, { quiet: true })
        .then((r) => {
          setChatId(last);
          setTitle(r.chat.title);
          // The revision and the project belong to the conversation. Without them a reload
          // would start a new revision – and the agent would restart the task instead of
          // continuing it – and the panel would lose the folder the work lives in.
          epochRef.current = r.chat.epoch ?? 0;
          setProjectId(r.chat.projectId ?? "");
          setMessages(r.messages);
          setTimeout(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }), 80);
          // A turn that was still running when the browser closed is picked up again.
          void attach(last);
        })
        .catch(() => newChat());
    } else {
      // Deferred so the state update happens outside the effect body.
      const t = setTimeout(() => newChat(), 0);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const save = useCallback(async (id: string, msgs: Msg[], t?: string) => {
    const clean = msgs.filter((m) => !m.streaming || m.content || m.tools?.length).map((m) => ({ ...m, streaming: false }));
    try {
      await api(`/api/chats/${id}`, { method: "PUT", json: { title: t ?? titleRef.current, model: modelRef.current, epoch: epochRef.current, projectId, messages: clean }, quiet: true });
      loadChats(q);
    } catch (e) { clientLog("error", "chat-save", `Could not save chat: ${(e as Error).message}`); }
  }, [loadChats, q, projectId]);

  /* ---------- scrolling ---------- */
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = dist < 90;
    setShowDown(dist > 240);
    setShowUp(el.scrollTop > 500);
  };
  useEffect(() => {
    if (stick.current) requestAnimationFrame(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; });
  }, [messages]);

  /* ---------- streaming run ---------- */
  const fileCodeBlocks = useCallback(async (chatSession: string, content: string) => {
    const blocks = extractCodeBlocks(content).filter((b) => b.code.trim());
    if (!blocks.length) return;
    const title = titleRef.current && titleRef.current !== "New chat" ? titleRef.current : "files";
    const folder = title.replace(/[^a-zA-Z0-9._ -]/g, "").trim().replace(/\s+/g, "-").slice(0, 48) || "files";
    const used = new Set<string>();
    let written = 0;
    for (const [i, b] of blocks.entries()) {
      const name = (b.path ?? `file-${i + 1}.${extFor(b.lang)}`).replace(/^\/+/, "");
      const path = `${folder}/${used.has(name) ? name.replace(/(\.[^./]+)?$/, `-${i + 1}$1`) : name}`;
      used.add(name);
      try {
        await api(`/api/sessions/${chatSession}/files`, { method: "POST", json: { action: "write", path, content: b.code }, quiet: true });
        written++;
      } catch {
        /* one blocked file must not stop the rest */
      }
    }
    if (written) clientLog("info", "workspace", `${written} file${written === 1 ? "" : "s"} filed under ${folder}/ in this chat's workspace`);
  }, []);


  /**
   * Reads the events of a job until it ends.
   *
   * The server keeps the events, so the reader can come and go: it picks up where it left
   * off and misses nothing. A window that closes is simply opened again.
   */
  const watchJob = useCallback(async (
    jobId: string,
    token: string,
    from: number,
    onEvent: (ev: Record<string, any>) => void,
    signal: AbortSignal,
  ): Promise<number> => {
    let cursor = from;
    for (let attempt = 0; attempt < 500; attempt++) {
      // The first window is opened right away; a closed one is opened again after a moment.
      if (attempt) await new Promise((r) => setTimeout(r, 400));
      const res = await fetch(`/api/jobs/${jobId}/events?after=${cursor}`, { headers: { "x-job-token": token }, signal });
      if (!res.ok || !res.body) throw new Error(`Server returned HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let ended = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: Record<string, any>;
          try { ev = JSON.parse(line); } catch { continue; }
          if (typeof ev.seq === "number") cursor = ev.seq;
          if (ev.t === "done") ended = true;
          onEvent(ev);
        }
        if (ended) return cursor;
      }
    }
    return cursor;
  }, []);

  /**
   * Applies one event of a turn to the answer that is being written.
   *
   * A turn that is picked up again after a reload goes through the same code, so the answer
   * looks the same either way.
   */
  const applyEvent = useCallback((draft: Msg, ev: Record<string, any>, think: { start: number }): Msg => {
    switch (ev.t) {
      case "progress": clientLog("info", "playground", `The turn is carrying on in the background (segment ${ev.segment}).`); break;
      case "start": return { ...draft, model: { provider: ev.provider, providerName: ev.providerName, model: ev.model, requested: ev.requested, via: ev.via } };
      case "text": if (think.start && !draft.thinkMs) draft = { ...draft, thinkMs: Date.now() - think.start }; return { ...draft, content: draft.content + ev.d };
      case "think": if (!think.start) think.start = Date.now(); return { ...draft, think: (draft.think ?? "") + ev.d };
      case "tool": { const t: ToolCall = { id: ev.id, name: ev.name, args: ev.args ?? {}, status: "running" }; return { ...draft, tools: [...(draft.tools ?? []).filter((x) => x.id !== t.id), t] }; }
      case "tool_result": return { ...draft, tools: (draft.tools ?? []).map((x) => (x.id === ev.id ? { ...x, status: ev.ok ? "ok" : "error", output: ev.output, length: ev.length } : x)) };
      case "plan": return { ...draft, plan: ev.items };
      case "sources": { const have = new Set((draft.sources ?? []).map((s) => s.url)); return { ...draft, sources: [...(draft.sources ?? []), ...(ev.items as { title: string; url: string }[]).filter((s) => !have.has(s.url))] }; }
      case "step": return { ...draft, steps: [...(draft.steps ?? []).filter((s) => s.id !== ev.id), { id: ev.id, label: ev.label, detail: ev.detail, status: ev.status }] };
      case "agent_start": return { ...draft, agentRuns: [...(draft.agentRuns ?? []), { agent: ev.agent, task: ev.task ?? "" }] };
      case "agent_end": return { ...draft, agentRuns: (draft.agentRuns ?? []).map((a, i) => (i === (draft.agentRuns ?? []).length - 1 ? { ...a, ok: ev.ok } : a)) };
      case "evaluation": return { ...draft, evaluations: [...(draft.evaluations ?? []), { expression: ev.expression, passed: !!ev.passed, evidence: ev.evidence }] };
      case "verification": return { ...draft, verification: { output: ev.output ?? "", ok: !!ev.ok } };
      case "todos": return { ...draft, todos: ev.items };
      case "goal": return { ...draft, goal: ev.text };
      case "compaction": clientLog("info", "playground", `Context compacted ${Math.round(ev.before / 1000)}K → ${Math.round(ev.after / 1000)}K tokens`); return { ...draft, compaction: { before: ev.before, after: ev.after, level: ev.level } };
      // The server ran out of its time budget and wrapped the turn up cleanly. The
      // answer is kept as it is; Continue resumes from the stored transcript.
      case "budget": clientLog("info", "playground", "The turn reached its time budget – press Continue to carry on."); return { ...draft, finish: "budget" };
      case "file": return { ...draft, files: [...(draft.files ?? []).filter((f) => f.path !== ev.path), { path: ev.path, name: ev.name, size: ev.size, description: ev.description }] };
      case "patch": {
        const p = ev.patch as SessionPatch;
        setPatchOpen(p);
        return { ...draft, notices: [...(draft.notices ?? []), `Proposed a patch for ${p.path} – review and approve it to apply the change.`] };
      }
      case "notice": if (ev.level === "warn") clientLog("warn", "playground", ev.message); return { ...draft, notices: [...(draft.notices ?? []), ev.message] };
      case "error": clientLog("error", "playground", ev.message, { reasons: ev.reasons }); return { ...draft, error: { message: ev.message, reasons: ev.reasons ?? [] } };
      case "done": return { ...draft, stats: { ms: ev.ms, promptTokens: ev.promptTokens, completionTokens: ev.completionTokens, steps: ev.steps, continuations: ev.continuations }, finish: ev.finish, plan: ev.plan?.length ? ev.plan : draft.plan };
    }
    return draft;
  }, []);

  /**
   * Picks a running turn up again.
   *
   * The turn runs on the server, so it kept going while the browser was closed. The events
   * are stored, so the answer is read from the beginning and the turn is watched again.
   */
  const attach = useCallback(async (chat: string) => {
    if (streaming || abort.current) return;
    let job: { id: string; token: string; status: string } | null = null;
    try {
      const r = await api<{ job: { id: string; token: string; status: string } | null }>(`/api/jobs?chatId=${encodeURIComponent(chat)}`, { quiet: true });
      job = r.job;
    } catch {
      return;
    }
    if (!job?.id) return;
    // The turn that is already running owns the conversation. The messages it wrote are
    // read from the server, and the rest is watched as it is written.
    const ac = new AbortController();
    abort.current = ac;
    setStreaming(true);
    stick.current = true;
    const asst: Msg = { id: `job-${job.id}`, role: "assistant", content: "", streaming: true };
    setMessages((ms) => (ms.some((m) => m.id === asst.id) ? ms : [...ms, asst]));
    let draft: Msg = asst;
    let raf = 0;
    const think = { start: 0 };
    const flush = () => { raf = 0; const d = draft; setMessages((ms) => ms.map((m) => (m.id === d.id ? d : m))); };
    const sched = () => { if (!raf) raf = requestAnimationFrame(flush); };
    try {
      await watchJob(job.id, job.token, 0, (ev) => { draft = applyEvent(draft, ev, think); sched(); }, ac.signal);
      clientLog("info", "playground", "The turn that was still running has been picked up again.");
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        draft = { ...draft, error: { message: (e as Error).message, reasons: [] } };
        clientLog("error", "playground", `Could not pick the running turn up again: ${(e as Error).message}`);
      }
    }
    if (raf) cancelAnimationFrame(raf);
    draft = { ...draft, streaming: false };
    setMessages((ms) => ms.map((m) => (m.id === draft.id ? draft : m)));
    setStreaming(false);
    abort.current = null;
    await save(chat, msgsRef.current.map((m) => (m.id === draft.id ? draft : m)));
  }, [streaming, watchJob, applyEvent, save]);

  const openChat = useCallback(async (id: string) => {
    if (streaming) return;
    const r = await api<{ chat: Chat; messages: Msg[] }>(`/api/chats/${id}`);
    setChatId(id);
    setTitle(r.chat.title);
    epochRef.current = r.chat.epoch ?? 0;
    setProjectId(r.chat.projectId ?? "");
    setMessages(r.messages.map((m) => ({ ...m, streaming: false })));
    localStorage.setItem("aeth.pg.last", id);
    stick.current = true;
    setDrawer(false);
    setTimeout(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }), 50);
    // A turn that was still running when the browser closed is picked up again.
    void attach(id);
  }, [streaming, attach]);

  const run = useCallback(async (history: Msg[], asst: Msg, cont = false) => {
    const id = chatIdRef.current;
    let draft: Msg = { ...asst, streaming: true, error: undefined, mode: { ...modes } };
    let raf = 0;
    const think = { start: 0 };
    const flush = () => { raf = 0; const d = draft; setMessages((ms) => ms.map((m) => (m.id === d.id ? d : m))); };
    const sched = () => { if (!raf) raf = requestAnimationFrame(flush); };
    const ac = new AbortController();
    abort.current = ac;
    setStreaming(true);
    stick.current = true;
    const payload = history.map((m) => ({ role: m.role, content: m.content, attachments: m.role === "user" ? m.attachments : undefined }));
    // A continuation is built on the server, in every mode: the server keeps the transcript of
    // the conversation, resumes from the exact character the answer stopped at, and streams
    // only the new text. The client keeps the partial answer it already shows and the two
    // halves join seamlessly.
    // The turn runs on the server as a job, so it carries on even if this tab is closed. The
    // watch below reads its events in order and can resume from any of them; Stop cancels the job.
    let jobId = "";
    let jobToken = "";
    try {
      const made = await fetch("/api/jobs", { method: "POST", headers: { "content-type": "application/json" }, signal: ac.signal, body: JSON.stringify({ messages: payload, model: modelRef.current, mode: modes, sessionId: id, epoch: epochRef.current, resume: cont, options: { temperature: opts.temperature >= 0 ? opts.temperature : undefined, systemPrompt: opts.systemPrompt || undefined, language: opts.language } }) });
      if (!made.ok) throw new Error(`Server returned HTTP ${made.status}`);
      ({ id: jobId, token: jobToken } = await made.json());
      await watchJob(jobId, jobToken, 0, (ev) => { draft = applyEvent(draft, ev, think); sched(); }, ac.signal);
    } catch (e) {
      if ((e as Error).name === "AbortError") {
        draft = { ...draft, finish: "aborted" };
        if (jobId) void fetch(`/api/jobs/${jobId}/cancel`, { method: "POST", headers: { "x-job-token": jobToken }, keepalive: true }).catch(() => {});
      }
      else { draft = { ...draft, error: { message: (e as Error).message, reasons: [] } }; clientLog("error", "playground", `Request failed: ${(e as Error).message}`); }
    }
    if (raf) cancelAnimationFrame(raf);
    draft = { ...draft, streaming: false, tools: draft.tools?.map((t) => (t.status === "running" ? { ...t, status: "error", output: t.output ?? "Interrupted" } : t)) };
    setMessages((ms) => ms.map((m) => (m.id === draft.id ? draft : m)));
    setStreaming(false);
    abort.current = null;
    const final = msgsRef.current.map((m) => (m.id === draft.id ? draft : m));
    // In a plain chat the code the answer produced is filed into the conversation's own
    // workspace, under a folder named after the chat – so nothing the model wrote is ever
    // lost in the scroll-back, and the side panel has something real to show.
    if (!modes.agent && !draft.error && draft.content && id) setTimeout(() => void fileCodeBlocks(id, draft.content), 0);
    const firstUser = final.find((m) => m.role === "user");
    let t = titleRef.current;
    if (t === "New chat" && firstUser) {
      t = (firstUser.content || firstUser.attachments?.[0]?.name || "New chat").replace(/\s+/g, " ").slice(0, 48);
      setTitle(t);
    }
    await save(id, final, t);
    if (!draft.error && firstUser && final.filter((m) => m.role === "assistant").length === 1 && draft.content) {
      api<{ text: string }>("/api/complete", { json: { task: "title", text: `User: ${firstUser.content.slice(0, 600)}\nAssistant: ${draft.content.slice(0, 600)}`, model: "auto" }, quiet: true })
        .then((r) => { if (r.text && chatIdRef.current === id) { setTitle(r.text); save(id, msgsRef.current, r.text); } })
        .catch(() => {});
    }
  }, [modes, opts, save, fileCodeBlocks, watchJob, applyEvent]);

  const send = async (text = input, extra?: Partial<typeof modes>) => {
    if (streaming) return;
    const content = text.trim();
    if (!content && !atts.length) return;
    if (busyFiles) return toast("Files are still being processed…", "info");
    if (extra) setModes({ ...modes, ...extra });
    const user: Msg = { id: uid(), role: "user", content, attachments: atts.length ? atts : undefined };
    const asst: Msg = { id: uid(), role: "assistant", content: "", streaming: true };
    const history = [...messages, user];
    setMessages([...history, asst]);
    setInput("");
    setAtts([]);
    if (taRef.current) taRef.current.style.height = "auto";
    await run(history, asst);
  };
  const idxOf = (id: string) => messages.findIndex((m) => m.id === id);
  const edit = (id: string, text: string) => {
    if (streaming) return;
    const i = idxOf(id);
    const history = [...messages.slice(0, i), { ...messages[i], content: text }];
    const asst: Msg = { id: uid(), role: "assistant", content: "", streaming: true };
    setMessages([...history, asst]);
    // The conversation changed, so the agent's memory of it no longer applies.
    epochRef.current++;
    run(history, asst);
  };
  const resend = (id: string) => {
    if (streaming) return;
    const history = messages.slice(0, idxOf(id) + 1);
    const asst: Msg = { id: uid(), role: "assistant", content: "", streaming: true };
    setMessages([...history, asst]);
    epochRef.current++;
    run(history, asst);
  };
  const regen = (id: string) => {
    if (streaming) return;
    const i = idxOf(id);
    const old = messages[i];
    const history = messages.slice(0, i);
    const asst: Msg = { id: uid(), role: "assistant", content: "", streaming: true, alts: old.content ? [...(old.alts ?? []), old.content] : old.alts };
    setMessages([...history, asst]);
    epochRef.current++;
    run(history, asst);
  };
  const continueGen = () => {
    if (streaming) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    run(messages, { ...last, finish: undefined, streaming: true }, true);
  };
  const del = (id: string) => { const next = messages.filter((m) => m.id !== id); setMessages(next); save(chatId, next); };
  const feedback = (id: string, v: "up" | "down") => { const next = messages.map((m) => (m.id === id ? { ...m, feedback: m.feedback === v ? undefined : v } : m)); setMessages(next); save(chatId, next); };
  // A partial answer is continued, never thrown away: "retry" on a cut-off answer picks up where it stopped.
  const retry = () => {
    const last = messages[messages.length - 1];
    if (last?.role !== "assistant") return;
    if (last.content && last.finish && last.finish !== "stop") continueGen();
    else regen(last.id);
  };
  // A turn that stopped because its time budget ran out carries on by itself, so a long task
  // finishes in the same answer. Capped, so a model that never finishes cannot loop forever.
  const autoConts = useRef(0);
  useEffect(() => {
    if (streaming) return;
    const last = messages[messages.length - 1];
    if (last?.role !== "assistant" || last.finish !== "budget" || last.error) {
      autoConts.current = 0;
      return;
    }
    if (autoConts.current >= 40) return;
    autoConts.current++;
    continueGen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, messages]);

  /* ---------- text to speech ---------- */
  const speak = (id: string, text: string) => {
    const s = window.speechSynthesis;
    if (!s) return toast("Speech synthesis is not supported in this browser", "err");
    if (speakingId === id) { s.cancel(); setSpeakingId(""); return; }
    s.cancel();
    const plain = mdToPlain(text.replace(/```[\s\S]*?```/g, " (code block) ")).replace(/\s+/g, " ").trim();
    const chunks = plain.match(/[^.!?।。\n]+[.!?।。]*/g)?.reduce<string[]>((a, p) => { const l = a[a.length - 1]; if (l && l.length + p.length < 220) a[a.length - 1] = l + p; else a.push(p); return a; }, []) ?? [plain];
    const lang = detectLang(plain);
    const voice = s.getVoices().find((v) => v.lang.startsWith(lang.slice(0, 2)));
    setSpeakingId(id);
    chunks.forEach((c, i) => {
      const u = new SpeechSynthesisUtterance(c.trim());
      u.lang = lang;
      if (voice) u.voice = voice;
      if (i === chunks.length - 1) { u.onend = () => setSpeakingId(""); u.onerror = () => setSpeakingId(""); }
      s.speak(u);
    });
  };
  useEffect(() => () => { window.speechSynthesis?.cancel(); }, []);

  /* ---------- voice input ---------- */
  const startVoice = async () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const auto = voiceLang === "auto";
    const v = voice.current;
    v.base = input;
    v.text = "";
    v.chunks = [];
    if (!SR && !auto) return toast("Speech recognition is not supported in this browser – choose Auto-detect (Whisper) or use Chrome/Edge.", "err");
    if (SR) {
      const r = new SR();
      r.continuous = true;
      r.interimResults = true;
      r.lang = auto ? navigator.language || "en-US" : voiceLang;
      r.onresult = (e: any) => {
        let fin = "", interim = "";
        for (let i = 0; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t; else interim += t; }
        v.text = fin;
        setInput((v.base ? v.base + " " : "") + fin + interim);
      };
      r.onerror = (e: any) => { if (e.error !== "no-speech" && e.error !== "aborted") { clientLog("error", "voice", `Speech recognition error: ${e.error}`); toast(`Voice error: ${e.error}`, "err"); } };
      r.onend = () => { if (!v.mr) setListening(false); };
      try { r.start(); v.sr = r; } catch { /* already started */ }
    }
    if (auto && navigator.mediaDevices) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mr = new MediaRecorder(stream);
        mr.ondataavailable = (e) => e.data.size && v.chunks.push(e.data);
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          v.mr = undefined;
          setListening(false);
          if (!v.chunks.length) return;
          try {
            const fd = new FormData();
            fd.set("file", new Blob(v.chunks, { type: mr.mimeType || "audio/webm" }), "voice.webm");
            fd.set("language", "auto");
            const r = await fetch("/api/transcribe", { method: "POST", body: fd });
            const j = await r.json();
            if (r.ok && j.text) { setInput((v.base ? v.base + " " : "") + j.text.trim()); toast(`Detected language: ${j.language || "auto"} · ${j.model}`); }
            else if (!SR) { clientLog("error", "voice", j.error ?? "Transcription failed"); toast(j.error ?? "Transcription failed", "err"); }
          } catch { /* keep browser text */ }
        };
        mr.start();
        v.mr = mr;
      } catch (e) { clientLog("warn", "voice", `Microphone unavailable: ${(e as Error).message}`); if (!SR) return toast("Microphone permission denied", "err"); }
    }
    setListening(true);
  };
  const stopVoice = () => { const v = voice.current; try { v.sr?.stop(); } catch { /* */ } if (v.mr && v.mr.state !== "inactive") v.mr.stop(); else setListening(false); };

  /* ---------- files ---------- */
  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusyFiles((n) => n + files.length);
    for (const f of files) {
      try { const a = await processFile(f); setAtts((x) => [...x, a]); }
      catch (e) { clientLog("error", "attachments", `Could not read ${f.name}: ${(e as Error).message}`); }
      setBusyFiles((n) => n - 1);
    }
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (files.length) { e.preventDefault(); addFiles(files.map((f, i) => (f.name && f.name !== "image.png" ? f : new File([f], `screenshot-${Date.now()}-${i}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type })))); }
  };

  /**
   * Write the code blocks of an answer into the conversation's workspace.
   *
   * The blocks land under a folder named after the chat title, so each conversation owns one
   * folder and the files in it are exactly the files that conversation produced. A block that
   * names its file (`html path=index.html`) keeps that name; the others are named from their
   * language.
   */
  /* ---------- workspace ---------- */
  // Keep track of the project this conversation's files live in, so the side panel shows the
  // right folder and repeated saves land in the same place.
  useEffect(() => {
    if (!chatId) return;
    let dead = false;
    api<{ project: { id: string; name: string } | null }>(`/api/projects?session=${encodeURIComponent(chatId)}`, { quiet: true })
      .then((r) => {
        if (dead) return;
        setSavedProject(r.project ?? null);
        // The conversation belongs to this project – the panel and the agent both follow it,
        // so the work stays in one folder instead of drifting back into the sandbox.
        if (r.project) setProjectId(r.project.id);
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [chatId]);

  /** Open the sheet that shows exactly which files will be written. */
  const saveFilesToWorkspace = useCallback((content: string) => {
    if (!extractFiles(content).length) {
      toast("That answer does not contain any code blocks.", "info");
      return;
    }
    setSaveSheet({
      key: Date.now(),
      content,
      title: titleRef.current && titleRef.current !== "New chat" ? titleRef.current : "Untitled chat",
    });
  }, [toast]);

  /** Write the reviewed files into the conversation's project folder. */
  const doSaveFiles = useCallback(
    async (folderName: string, files: { path: string; content: string }[]) => {
      setSavingFiles(true);
      try {
        let project = savedProject;
        if (!project) {
          const r = await api<{ project: { id: string; name: string } }>("/api/projects", {
            method: "POST",
            json: {
              action: "save-files",
              title: folderName,
              sessionId: chatIdRef.current,
              description: `Files from the conversation “${folderName}”.`,
              files,
            },
          });
          project = r.project;
        } else {
          // The conversation already has a folder – the files go there.
          for (const f of files) {
            await api(`/api/projects/${project.id}`, { method: "POST", json: { action: "write", path: f.path, content: f.content }, quiet: true });
          }
        }
        setSavedProject(project);
        setProjectId(project.id);
        setSaveSheet(null);
        setDockOpen(true);
        setDockRoot({ kind: "project", id: project.id, name: project.name });
        toast(`${files.length} file${files.length > 1 ? "s" : ""} saved to “${project.name}”`, "ok");
      } catch (e) {
        toast((e as Error).message, "err");
      } finally {
        setSavingFiles(false);
      }
    },
    [savedProject, toast, setDockOpen],
  );

  // The panel follows the conversation: the agent's sandbox while it works, the saved project
  // once the files have been filed away.
  useEffect(() => {
    const next = !chatId
      ? null
      : projectId
        ? { kind: "project" as const, id: projectId, name: savedProject?.name || title || "Project" }
        : modes.agent
          ? { kind: "session" as const, id: chatId, name: title || "Session sandbox" }
          : savedProject
            ? { kind: "project" as const, id: savedProject.id, name: savedProject.name }
            : null;
    const t = setTimeout(() => setDockRoot(next), 0);
    return () => clearTimeout(t);
  }, [chatId, modes.agent, savedProject, title, projectId]);

  const grouped = (() => {
    const g: Record<string, Chat[]> = {};
    const now = Date.now();
    for (const c of chats) {
      const d = (now - new Date(c.updatedAt).getTime()) / 864e5;
      const k = c.pinned ? "Pinned" : d < 1 ? "Today" : d < 2 ? "Yesterday" : d < 7 ? "Previous 7 days" : d < 30 ? "Previous 30 days" : "Older";
      (g[k] ??= []).push(c);
    }
    return ["Pinned", "Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"].filter((k) => g[k]).map((k) => [k, g[k]] as const);
  })();
  const startDrag = useDragResize({ axis: "x", min: 220, max: Math.min(760, typeof window !== "undefined" ? window.innerWidth * 0.6 : 600), value: histW, onChange: setHistW });
  const startDockDrag = useDragResize({ axis: "x", min: 360, max: Math.min(980, typeof window !== "undefined" ? window.innerWidth * 0.62 : 700), value: dockWidth, onChange: setDockWidth, invert: true });
  const activeModes = [modes.thinking && "thinking", modes.web && "web", modes.agent && "agent"].filter(Boolean) as string[];

  const History = (
    <div className="flex h-full min-h-0 flex-col bg-bg2">
      <div className="space-y-3 p-3 pb-2">
        <button className="btn btn-primary w-full !h-10" onClick={newChat}><MessageSquarePlus size={15} /> New chat</button>
        <SearchBox value={q} onChange={setQ} placeholder="Search chats…" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {grouped.map(([k, list]) => (
          <div key={k} className="mb-3">
            <div className="px-2.5 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-wider text-faint">{k}</div>
            {list.map((c) => (
              <div key={c.id} onClick={() => openChat(c.id)} className={cx("group flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 transition", c.id === chatId ? "bg-accent/12 text-accent2" : "hover:bg-panel2")}>
                {renaming === c.id ? (
                  <input autoFocus className="input !h-7 flex-1 !px-2" defaultValue={c.title} onClick={(e) => e.stopPropagation()} onBlur={async (e) => { const t = e.target.value.trim() || c.title; setRenaming(""); await api(`/api/chats/${c.id}`, { method: "PUT", json: { title: t } }); if (c.id === chatId) setTitle(t); loadChats(q); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(""); }} />
                ) : (
                  <>
                    {c.pinned && <Pin size={12} className="flex-none text-warn" />}
                    <span className="min-w-0 flex-1 truncate text-[13px]">{c.title}</span>
                    <span className="flex flex-none items-center gap-0.5 sm:hidden sm:group-hover:flex">
                      <button className="rounded-md p-1 text-faint hover:bg-panel3 hover:text-fg" title="Rename" onClick={(e) => { e.stopPropagation(); setRenaming(c.id); }}><Pencil size={12} /></button>
                      <button className="rounded-md p-1 text-faint hover:bg-panel3 hover:text-fg" title={c.pinned ? "Unpin" : "Pin"} onClick={async (e) => { e.stopPropagation(); await api(`/api/chats/${c.id}`, { method: "PUT", json: { pinned: !c.pinned } }); loadChats(q); }}><Pin size={12} /></button>
                      <button className="rounded-md p-1 text-faint hover:bg-panel3 hover:text-danger" title="Delete" onClick={async (e) => { e.stopPropagation(); if (!confirm(`Delete “${c.title}”?`)) return; await api(`/api/chats/${c.id}`, { method: "DELETE" }); if (c.id === chatId) newChat(); loadChats(q); }}><Trash2 size={12} /></button>
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
        {!chats.length && <div className="px-4 py-10 text-center text-[12.5px] text-muted">{q ? "No chats match your search." : "Your conversations will appear here."}</div>}
      </div>
    </div>
  );

  const empty = !messages.length;
  const toggleMode = (k: keyof typeof modes) => setModes({ ...modes, [k]: !modes[k] });

  return (
    <div className="relative flex h-full min-h-0" onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }} onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles([...e.dataTransfer.files]); }}>
      {/* history – desktop */}
      <div className="relative hidden flex-none md:block" style={{ width: histOpen ? histW : 0, transition: "width .2s" }}>
        <div className={cx("h-full overflow-hidden", !histOpen && "invisible")} style={{ width: histW }}>{History}</div>
        {histOpen && <div onPointerDown={startDrag} className="group absolute -right-1 top-0 z-20 h-full w-2 cursor-col-resize"><div className="mx-auto h-full w-px bg-line transition group-hover:w-[3px] group-hover:bg-accent/60" /></div>}
        <PanelToggle side="left" open={histOpen} onClick={() => setHistOpen(!histOpen)} label="chat history" className="absolute -right-[13px] top-5 z-30" />
      </div>
      {/* history – mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-[75] md:hidden" onClick={() => setDrawer(false)}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div className="anim-up absolute inset-y-0 left-0 w-[86%] max-w-[340px] shadow-2xl" onClick={(e) => e.stopPropagation()}>{History}</div>
        </div>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* header */}
        <div className="flex h-14 flex-none items-center gap-2 px-3 md:px-5">
          <button className="btn btn-ghost btn-icon md:hidden" onClick={() => setDrawer(true)} aria-label="History"><Menu size={18} /></button>
          <ModelPicker value={effModel} onChange={(v) => setModel(v)} />
          <div className="hidden min-w-0 flex-1 truncate px-2 text-[13px] text-muted lg:block">{title !== "New chat" ? title : ""}</div>
          <div className="ml-auto flex items-center gap-1.5">
            {messages.length > 0 && <button className="btn btn-ghost btn-icon btn-sm hidden sm:inline-flex" title="Export chat as Markdown" onClick={() => downloadBlob(`${title.replace(/[^\w\- ]+/g, "")}.md`, `# ${title}\n\n` + messages.map((m) => `## ${m.role === "user" ? "You" : m.model?.model ?? "Assistant"}\n\n${m.content}`).join("\n\n---\n\n"), "text/markdown")}><Download size={15} /></button>}
            <button className={cx("btn btn-ghost btn-icon btn-sm", dockOpen && "!bg-accent/15 !text-accent2")} title="Workspace – files, code, preview, terminal and publishing" onClick={() => setDockOpen(!dockOpen)}><FolderOpen size={15} /></button>
            <button className="btn btn-ghost btn-icon btn-sm" title="Session workspace – files produced in this chat" onClick={() => setFilesOpen(true)}><Files size={15} /></button>
            <div className="relative">
              <button className={cx("btn btn-ghost btn-icon btn-sm", optOpen && "!bg-panel2")} title="Chat options" onClick={() => setOptOpen(!optOpen)}><SlidersHorizontal size={15} /></button>
              {optOpen && (<><div className="fixed inset-0 z-40" onClick={() => setOptOpen(false)} />
                <div className="menu anim-pop absolute right-0 top-full z-50 mt-2 w-[min(330px,92vw)] space-y-4 p-4">
                  <div><div className="mb-1 flex justify-between text-[12px] font-semibold"><span>Temperature</span><span className="text-accent2">{opts.temperature < 0 ? "default" : opts.temperature.toFixed(1)}</span></div><input type="range" min={-0.1} max={2} step={0.1} className="w-full accent-emerald-500" value={opts.temperature < 0 ? -0.1 : opts.temperature} onChange={(e) => setOpts({ ...opts, temperature: Number(e.target.value) < 0 ? -1 : Number(e.target.value) })} /></div>
                  <div><label className="label">Reply language</label><select className="input" value={opts.language} onChange={(e) => setOpts({ ...opts, language: e.target.value })}>{LANGS.map(([c, n]) => <option key={c} value={c === "auto" ? "auto" : n.split(" (")[0]}>{c === "auto" ? "Same as my message" : n}</option>)}</select></div>
                  <div><label className="label">System prompt (this device)</label><textarea className="input" rows={3} value={opts.systemPrompt} onChange={(e) => setOpts({ ...opts, systemPrompt: e.target.value })} placeholder="Custom instructions…" /></div>
                </div></>)}
            </div>
            <button className="btn btn-sm" onClick={newChat}><Plus size={14} /><span className="hidden sm:inline">New</span></button>
          </div>
        </div>

        {/* conversation */}
        <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto scroll-smooth">
          <div className="mx-auto w-full max-w-[820px] px-4 pb-6 pt-2 md:px-6">
            {empty ? (
              <div className="flex min-h-[55dvh] flex-col items-center justify-center text-center anim-up">
                <div className="mb-4 grid h-16 w-16 place-items-center rounded-3xl bg-gradient-to-br from-emerald-400 via-sky-500 to-violet-500 shadow-lg shadow-emerald-500/20"><Sparkles size={30} className="text-white" /></div>
                <h1 className="text-2xl font-bold tracking-tight md:text-3xl">How can I help today?</h1>
                <p className="mt-2 max-w-md text-[13.5px] text-muted">Ask anything, attach files or screenshots, search the web, think deeply – or switch on Agent mode and let me build things in the workspace.</p>
                <div className="mt-8 grid w-full max-w-2xl gap-2.5 sm:grid-cols-2">
                  {SUGGESTIONS.map((s) => (
                    <button key={s.t} onClick={() => { setModes({ thinking: !!s.thinking, web: !!s.web, agent: !!s.agent }); setInput(s.p); taRef.current?.focus(); }} className="card group flex items-start gap-3 p-4 text-left transition hover:ring-accent/40">
                      <span className="grid h-9 w-9 flex-none place-items-center rounded-xl bg-accent/12 text-accent2"><s.i size={17} /></span>
                      <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-semibold">{s.t}</span><span className="block text-[12px] text-muted">{s.d}</span></span>
                      <ArrowUpRight size={14} className="text-faint transition group-hover:text-accent2" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-7 pt-4">
                {messages.map((m, i) => <MessageView key={m.id} m={m} last={i === messages.length - 1} speaking={speakingId === m.id} onEdit={edit} onDelete={del} onResend={resend} onRegen={regen} onContinue={continueGen} onSpeak={speak} onFeedback={feedback} onRetry={retry} onSaveFiles={(c) => void saveFilesToWorkspace(c)} />)}
              </div>
            )}
          </div>
        </div>

        {/* scroll buttons */}
        <div className="pointer-events-none absolute bottom-[132px] right-4 z-20 flex flex-col gap-2 md:right-8">
          {showUp && <button className="panel-toggle pointer-events-auto !h-9 !w-9 animate-[fadeUp_.2s]" title="Go to top" onClick={() => { stick.current = false; scroller.current?.scrollTo({ top: 0, behavior: "smooth" }); }}><ArrowUp size={16} /></button>}
          {showDown && <button className="panel-toggle pointer-events-auto !h-9 !w-9 animate-[fadeUp_.2s]" title="Go to latest" onClick={() => { stick.current = true; scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }}><ArrowDown size={16} /></button>}
        </div>

        {/* composer */}
        <div className="flex-none px-3 pb-3 md:px-6">
          <div className={cx("mx-auto w-full max-w-[820px] rounded-3xl bg-panel p-2.5 shadow-[0_8px_40px_-12px_rgba(0,0,0,.6)] ring-1 transition", drag ? "ring-2 ring-accent" : "ring-line2 focus-within:ring-accent/50")}>
            {(atts.length > 0 || busyFiles > 0 || activeModes.length > 0) && (
              <div className="mb-2 flex flex-wrap items-center gap-2 px-1 pt-1">
                {activeModes.map((k) => (
                  <span key={k} className="flex items-center gap-1.5 rounded-full bg-accent/15 py-1 pl-2.5 pr-1.5 text-[12px] font-semibold capitalize text-accent2">
                    {k === "thinking" ? <Brain size={13} /> : k === "web" ? <Globe size={13} /> : <Bot size={13} />}{k === "web" ? "Web search" : k}
                    <button className="rounded-full p-0.5 hover:bg-accent/25" onClick={() => toggleMode(k as keyof typeof modes)} aria-label={`Disable ${k}`}><X size={12} /></button>
                  </span>
                ))}
                {atts.map((a, i) => <AttachmentChip key={i} a={a} onRemove={() => setAtts((x) => x.filter((_, k) => k !== i))} />)}
                {busyFiles > 0 && <span className="flex items-center gap-2 text-[12px] text-muted"><Spinner size={12} /> Processing {busyFiles}…</span>}
              </div>
            )}
            <textarea ref={taRef} rows={1} value={input} onChange={(e) => { setInput(e.target.value); e.target.style.height = "auto"; e.target.style.height = Math.min(e.target.scrollHeight, 260) + "px"; }} onPaste={onPaste}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia("(pointer: coarse)").matches) { e.preventDefault(); send(); } }}
              placeholder={listening ? "Listening…" : modes.agent ? "Describe what the agent should build or do…" : "Message Aethryn…  (paste screenshots, drop files)"} className="max-h-[260px] min-h-[44px] w-full resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed outline-none placeholder:text-faint" />
            <div className="flex items-center gap-1.5 px-1">
              <div className="relative">
                <button className={cx("btn btn-icon !rounded-full", plus && "!bg-accent/20 !text-accent2")} onClick={() => setPlus(!plus)} aria-label="Add" title="Add files & modes"><Plus size={18} className={cx("transition", plus && "rotate-45")} /></button>
                {plus && (<><div className="fixed inset-0 z-40" onClick={() => setPlus(false)} />
                  <div className="menu anim-pop absolute bottom-full left-0 z-50 mb-2 w-[min(300px,86vw)] p-1.5" style={{ background: "var(--solid)" }}>
                    <button className="row-hover flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left" onClick={() => { fileRef.current?.click(); setPlus(false); }}><Paperclip size={17} className="text-accent2" /><span><span className="block text-[13px] font-semibold">Add photos &amp; files</span><span className="block text-[11px] text-faint">Images, code, documents, ZIP archives</span></span></button>
                    <div className="mx-3 my-1 h-px bg-line" />
                    {([["thinking", Brain, "Thinking", "Reason step-by-step before answering"], ["web", Globe, "Web search", "Ground answers in live results"], ["agent", Bot, "Agent", "Plan, use tools & workspace until done"]] as const).map(([k, Icon, n, d]) => (
                      <div key={k} className="row-hover flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5" onClick={() => toggleMode(k)}><Icon size={17} className={modes[k] ? "text-accent2" : "text-muted"} /><span className="min-w-0 flex-1"><span className="block text-[13px] font-semibold">{n}</span><span className="block text-[11px] text-faint">{d}</span></span><Toggle small on={modes[k]} onChange={() => toggleMode(k)} /></div>
                    ))}
                  </div></>)}
                <input ref={fileRef} type="file" multiple hidden onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
              </div>
              <div className="relative ml-auto flex items-center gap-1.5">
                <div className="relative flex">
                  <button className={cx("btn btn-icon !rounded-full !rounded-r-none", listening && "!bg-danger/20 !text-danger")} onClick={listening ? stopVoice : startVoice} title={listening ? "Stop voice input" : "Voice input"}>{listening ? <MicOff size={17} className="blink" /> : <Mic size={17} />}</button>
                  <button className="btn !rounded-full !rounded-l-none !px-1.5" onClick={() => setLangMenu(!langMenu)} title="Voice language"><Languages size={13} className="text-muted" /><SelectChevron open={langMenu} size={11} className="text-faint" /></button>
                  {langMenu && (<><div className="fixed inset-0 z-40" onClick={() => setLangMenu(false)} />
                    <div className="menu anim-pop absolute bottom-full right-0 z-50 mb-2 max-h-72 w-60 overflow-y-auto p-1.5" style={{ background: "var(--solid)" }}>
                      <div className="px-3 pb-1 pt-1.5 text-[10.5px] font-bold uppercase tracking-wider text-faint">Voice language</div>
                      {LANGS.map(([c, n]) => <button key={c} className="row-hover flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px]" onClick={() => { setVoiceLang(c); setLangMenu(false); }}>{n}{voiceLang === c && <Check size={14} className="text-accent2" />}</button>)}
                      <div className="px-3 pb-2 pt-1 text-[10.5px] leading-snug text-faint">Auto-detect uses your browser language live and refines with Whisper (Groq/OpenAI) when enabled.</div>
                    </div></>)}
                </div>
                {streaming ? <button className="btn btn-icon !h-10 !w-10 !rounded-full !bg-fg !text-bg" onClick={() => abort.current?.abort()} title="Stop"><Square size={14} fill="currentColor" /></button>
                  : <button className="btn btn-primary btn-icon !h-10 !w-10 !rounded-full" disabled={!input.trim() && !atts.length} onClick={() => send()} title="Send"><ArrowUp size={18} strokeWidth={2.5} /></button>}
              </div>
            </div>
          </div>
          <div className="mx-auto mt-1.5 max-w-[820px] text-center text-[10.5px] text-faint">Aethryn can make mistakes. The actual model that answered is shown above each reply.</div>
        </div>
        {drag && <div className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-3xl bg-accent/10 text-[15px] font-semibold text-accent2 ring-2 ring-dashed ring-accent"><div className="flex items-center gap-2"><SearchIcon size={18} /> Drop files to attach</div></div>}
      </div>

      {/* the side workspace panel */}
      {dockOpen && (
        <>
          <div className="relative hidden flex-none md:block" style={{ width: dockWidth, maxWidth: "52vw", transition: "width .2s" }}>
            <div className="h-full overflow-hidden" style={{ width: "100%" }}>
              <WorkspaceDock
                root={dockRoot}
                open={dockOpen}
                agentMode={modes.agent}
                onClose={() => setDockOpen(false)}
                onSaveFiles={() => {
                  const last = [...messages].reverse().find((m) => m.role === "assistant" && m.content);
                  if (!last) return toast("There is nothing to save yet.", "info");
                  void saveFilesToWorkspace(last.content);
                }}
                onFiled={(project) => {
                  // The sandbox became a project – the panel follows it, and so does the
                  // conversation, so the agent keeps working in that one folder.
                  setProjectId(project.id);
                  setSavedProject({ id: project.id, name: project.name });
                  setDockRoot({ kind: "project", id: project.id, name: project.name });
                }}
                onToast={(m, k) => toast(m, k)}
              />
            </div>
            <div onPointerDown={startDockDrag} className="group absolute -left-1 top-0 z-20 h-full w-2 cursor-col-resize">
              <div className="mx-auto h-full w-px bg-line transition group-hover:w-[3px] group-hover:bg-accent/60" />
            </div>
          </div>
          {/* the panel on small screens */}
          <div className="fixed inset-0 z-[72] md:hidden">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setDockOpen(false)} />
            <div className="anim-up absolute inset-y-0 right-0 w-[min(560px,94vw)] overflow-hidden bg-bg2 shadow-2xl">
              <WorkspaceDock
                root={dockRoot}
                open={dockOpen}
                agentMode={modes.agent}
                onClose={() => setDockOpen(false)}
                onSaveFiles={() => {
                  const last = [...messages].reverse().find((m) => m.role === "assistant" && m.content);
                  if (!last) return toast("There is nothing to save yet.", "info");
                  void saveFilesToWorkspace(last.content);
                }}
                onFiled={(project) => {
                  // The sandbox became a project – the panel follows it, and so does the
                  // conversation, so the agent keeps working in that one folder.
                  setProjectId(project.id);
                  setSavedProject({ id: project.id, name: project.name });
                  setDockRoot({ kind: "project", id: project.id, name: project.name });
                }}
                onToast={(m, k) => toast(m, k)}
              />
            </div>
          </div>
        </>
      )}

      {saveSheet && (
        <SaveFilesModal
          key={saveSheet.key}
          content={saveSheet.content}
          defaultTitle={saveSheet.title}
          busy={savingFiles}
          onClose={() => setSaveSheet(null)}
          onSave={(t, f) => void doSaveFiles(t, f)}
        />
      )}

      <SessionFilesPanel sessionId={chatId} open={filesOpen} onClose={() => setFilesOpen(false)} onError={(m) => m && toast(m, "err")} />
      <PatchApproval
        patch={patchOpen}
        onClose={() => setPatchOpen(null)}
        onApply={async (id) => {
          const r = await api<{ ok: boolean; message: string }>(`/api/sessions/${chatId}/files`, { json: { action: "apply", id } });
          toast(r.ok ? "Patch applied" : r.message, r.ok ? "ok" : "err");
          setPatchOpen(null);
        }}
        onReject={async (id) => {
          await api(`/api/sessions/${chatId}/files`, { json: { action: "reject", id }, quiet: true });
          toast("Patch discarded", "info");
          setPatchOpen(null);
        }}
      />
    </div>
  );
}
