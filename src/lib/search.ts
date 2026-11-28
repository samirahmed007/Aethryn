import type { Settings } from "./store";

export type SearchResult = { title: string; url: string; snippet: string };

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function decodeEntities(s: string) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
const strip = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

async function timedFetch(url: string, init: RequestInit = {}, ms = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ac.signal, headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9", ...(init.headers ?? {}) } });
  } finally {
    clearTimeout(t);
  }
}

function unwrapBing(u: string) {
  try {
    const x = new URL(u);
    if (x.hostname.endsWith("bing.com") && x.pathname.startsWith("/ck/a")) {
      const enc = x.searchParams.get("u");
      if (enc?.startsWith("a1")) return Buffer.from(enc.slice(2).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    }
  } catch { /* */ }
  return u;
}

async function bing(q: string, n: number): Promise<SearchResult[]> {
  const r = await timedFetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en&count=${n}`);
  const html = await r.text();
  const out: SearchResult[] = [];
  for (const block of html.split('<li class="b_algo"').slice(1)) {
    const a = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/) ?? block.match(/class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: strip(a[2]), url: unwrapBing(decodeEntities(a[1])), snippet: p ? strip(p[1]) : "" });
    if (out.length >= n) break;
  }
  return out;
}

async function ddg(q: string, n: number): Promise<SearchResult[]> {
  const r = await timedFetch("https://html.duckduckgo.com/html/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `q=${encodeURIComponent(q)}` });
  const html = await r.text();
  const out: SearchResult[] = [];
  const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < n) {
    let url = decodeEntities(m[1]);
    const u = url.match(/uddg=([^&]+)/);
    if (u) url = decodeURIComponent(u[1]);
    out.push({ title: strip(m[2]), url, snippet: strip(m[3]) });
  }
  return out;
}

async function wiki(q: string, n: number): Promise<SearchResult[]> {
  const r = await timedFetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=${n}`);
  const j = await r.json();
  return (j?.query?.search ?? []).map((x: { title: string; snippet: string }) => ({
    title: x.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(x.title.replace(/ /g, "_"))}`,
    snippet: strip(x.snippet),
  }));
}

export async function webSearch(query: string, st: Settings, n = 8): Promise<{ results: SearchResult[]; engine: string }> {
  const engines: [string, () => Promise<SearchResult[]>][] = [];
  const pref = st.searchEngine;
  if (st.tavilyKey && (pref === "auto" || pref === "tavily"))
    engines.push([
      "tavily",
      async () => {
        const r = await timedFetch("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${st.tavilyKey}` }, body: JSON.stringify({ query, max_results: n }) });
        const j = await r.json();
        return (j.results ?? []).map((x: { title: string; url: string; content: string }) => ({ title: x.title, url: x.url, snippet: x.content }));
      },
    ]);
  if (st.braveKey && (pref === "auto" || pref === "brave"))
    engines.push([
      "brave",
      async () => {
        const r = await timedFetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${n}`, { headers: { "x-subscription-token": st.braveKey, accept: "application/json" } });
        const j = await r.json();
        return (j.web?.results ?? []).map((x: { title: string; url: string; description: string }) => ({ title: x.title, url: x.url, snippet: strip(x.description ?? "") }));
      },
    ]);
  if (st.searxngUrl && (pref === "auto" || pref === "searxng"))
    engines.push([
      "searxng",
      async () => {
        const r = await timedFetch(`${st.searxngUrl.replace(/\/$/, "")}/search?q=${encodeURIComponent(query)}&format=json`);
        const j = await r.json();
        return (j.results ?? []).slice(0, n).map((x: { title: string; url: string; content: string }) => ({ title: x.title, url: x.url, snippet: x.content ?? "" }));
      },
    ]);
  engines.push(["bing", () => bing(query, n)], ["duckduckgo", () => ddg(query, n)], ["wikipedia", () => wiki(query, n)]);
  const errors: string[] = [];
  for (const [name, fn] of engines) {
    try {
      const results = await fn();
      if (results.length) return { results, engine: name };
      errors.push(`${name}: no results`);
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
    }
  }
  throw new Error("Web search failed – " + errors.join("; "));
}

export async function fetchUrl(url: string, maxChars = 60000): Promise<{ title: string; text: string; status: number; truncated: boolean }> {
  if (!/^https?:\/\//i.test(url)) throw new Error("URL must start with http(s)://");
  const r = await timedFetch(url, {}, 30000);
  const ct = r.headers.get("content-type") ?? "";
  let text = await r.text();
  let title = "";
  if (ct.includes("html") || /^\s*<(!doctype|html)/i.test(text)) {
    title = strip(text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
    text = text
      .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
      .replace(/<h([1-6])[^>]*>/gi, (_, n) => "\n" + "#".repeat(Number(n)) + " ")
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, h, t) => `${strip(t)} (${h})`)
      .replace(/<[^>]+>/g, " ");
    text = decodeEntities(text).replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
  }
  const truncated = text.length > maxChars;
  return { title, text: truncated ? text.slice(0, maxChars) : text, status: r.status, truncated };
}
