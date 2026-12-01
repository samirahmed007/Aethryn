#!/usr/bin/env node
/**
 * Aethryn smoke test.
 *
 * It checks the parts of the app that have to work no matter what: the workspace, the preview,
 * the bundler, the memory of a task and the MCP registry. It never needs an API key.
 *
 *   node scripts/smoke.mjs                          → against http://localhost:3111
 *   node scripts/smoke.mjs https://aethryn-pi.vercel.app
 *   node scripts/smoke.mjs http://localhost:3111 --agent   → also runs one real agent turn
 *
 * The script exits with 1 when a check fails, so it can be used in CI.
 */

const BASE = (process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "http://localhost:3111").replace(/\/+$/, "");
const WITH_AGENT = process.argv.includes("--agent");

let failed = 0;
const results = [];

function ok(name, cond, extra = "") {
  results.push({ name, cond: !!cond, extra });
  if (!cond) failed++;
  const mark = cond ? "PASS" : "FAIL";
  console.log(`  ${mark}  ${name}${!cond && extra ? `  →  ${String(extra).slice(0, 300)}` : ""}`);
}

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, text };
}

function flatten(nodes, out = []) {
  for (const n of nodes) {
    out.push(n);
    if (n.children) flatten(n.children, out);
  }
  return out;
}

const stamp = Date.now();
const session = `smoke-${stamp}`;

console.log(`\nAethryn smoke test → ${BASE}\n`);

/* ------------------------------------------------------------------ the app */
console.log("the app");
{
  const home = await call("GET", "/");
  ok("the home page is served", home.status === 200);
  const boot = await call("GET", "/api/bootstrap");
  ok("the catalogue is available", boot.status === 200 && Array.isArray(boot.json?.models) && boot.json.models.length > 0);
  const health = await call("GET", "/api/health");
  ok("the health endpoint answers", health.status === 200);
}

/* ------------------------------------------------------------------ the workspace */
console.log("\nthe workspace");
let projectId = "";
{
  const created = await call("POST", "/api/projects", { action: "create", name: `Smoke ${stamp}` });
  projectId = created.json?.project?.id ?? "";
  ok("a project can be created", !!projectId, created.text);

  const html = "<!doctype html><html><head><title>Smoke</title><link rel=stylesheet href=style.css></head><body><h1>Smoke</h1></body></html>";
  await call("POST", `/api/projects/${projectId}`, { action: "write", path: "index.html", content: html });
  await call("POST", `/api/projects/${projectId}`, { action: "write", path: "style.css", content: "body{color:#7ee787}" });
  await call("POST", `/api/projects/${projectId}`, { action: "write", path: "app.js", content: "console.log(1)" });

  const tree = await call("GET", `/api/projects/${projectId}`);
  const paths = flatten(tree.json?.tree ?? []).map((n) => n.path);
  ok("the files show up in the tree", paths.includes("index.html") && paths.includes("style.css"), paths.join(", "));

  const read = await call("GET", `/api/projects/${projectId}?file=index.html`);
  ok("a file can be read back", String(read.json?.text ?? "").includes("<h1>Smoke</h1>"));
}

/* ------------------------------------------------------------------ the preview */
console.log("\nthe preview");
{
  const page = await call("GET", `/api/preview/project/${projectId}/index.html`);
  ok("the page is served", page.status === 200 && page.text.includes("Smoke"), page.status);
  ok("the base points at the page's own folder", page.text.includes(`<base href="/api/preview/project/${projectId}/`), page.text.slice(0, 200));
  const css = await call("GET", `/api/preview/project/${projectId}/style.css`);
  ok("the stylesheet is served next to it", css.status === 200 && css.text.includes("#7ee787"));
}

/* ------------------------------------------------------------------ publishing */
console.log("\npublishing");
{
  const pub = await call("POST", "/api/workspace/publish", { kind: "project", id: projectId, target: "static" });
  ok("a bundle is produced", pub.status === 200 && !!pub.json?.file, pub.text);
  ok("the bundle is self-contained", pub.status === 200 && !String(pub.json?.file ?? "").endsWith("index.html"));
  const zip = await call("GET", `/api/workspace/download?path=&root=project:${encodeURIComponent(projectId)}&zip=1`);
  ok("the project can be downloaded as a zip", zip.status === 200);
}

/* ------------------------------------------------------------------ the session workspace */
console.log("\nthe session workspace");
{
  await call("POST", `/api/sessions/${session}/files`, { action: "write", path: "notes.md", content: "# notes" });
  const files = await call("GET", `/api/sessions/${session}/files`);
  ok("a session can hold files", (files.json?.files ?? []).some((f) => f.path === "notes.md"), files.text);
  ok("the session survives on its own", files.json?.ephemeral === false, files.text);
}

/* ------------------------------------------------------------------ filing the work */
console.log("\nfiling the work under a project");
{
  const filed = await call("POST", "/api/projects", { action: "save-files", title: `Filed ${stamp}`, sessionId: session, files: [] });
  ok("the sandbox is filed under a project", filed.status === 200 && !!filed.json?.project?.id, filed.text);
  ok("the files are moved, not copied", (filed.json?.moved ?? 0) > 0 || (filed.json?.written ?? []).length > 0, filed.text);
  const left = await call("GET", `/api/sessions/${session}/files`);
  ok("the sandbox is empty afterwards", (left.json?.files ?? []).length === 0, left.text);
}

/* ------------------------------------------------------------------ the memory of a task */
console.log("\nthe memory of a task");
{
  const msgs = [
    { id: `m-${stamp}-1`, role: "user", content: "Build a page." },
    { id: `m-${stamp}-2`, role: "assistant", content: "Done.", goal: "Ship a page", plan: [{ text: "Write it", status: "done" }] },
  ];
  const put = await call("PUT", `/api/chats/${session}`, { title: "Smoke chat", model: "auto", epoch: 0, messages: msgs });
  ok("a conversation can be saved", put.status === 200, put.text);
  const back = await call("GET", `/api/chats/${session}`);
  ok("the conversation comes back", (back.json?.messages ?? []).length === 2, back.text);
  ok("the goal travels with it", String(back.json?.messages?.[1]?.goal ?? "") === "Ship a page", back.text);
  const mem = await call("GET", `/api/agent-session?session=${session}`);
  ok("the memory endpoint answers", mem.status === 200);
}

/* ------------------------------------------------------------------ MCP */
console.log("\nMCP");
{
  const mcp = await call("GET", "/api/mcp");
  ok("the MCP registry answers", mcp.status === 200 && Array.isArray(mcp.json?.presets));
  ok("the built-in servers are offered", (mcp.json?.presets ?? []).length >= 10, (mcp.json?.presets ?? []).length);
  const unknown = await call("POST", "/api/mcp", { action: "test", id: "does-not-exist" });
  ok("an unknown server is reported, not ignored", unknown.status >= 400);
}

/* ------------------------------------------------------------------ an agent turn */
if (WITH_AGENT) {
  console.log("\nan agent turn");
  const boot = await call("GET", "/api/bootstrap");
  const free = (boot.json?.models ?? []).find((m) => m.providerId === "apisfreellm") ?? (boot.json?.models ?? [])[0];
  const sid = `smoke-agent-${stamp}`;
  const res = await fetch(BASE + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Use write_file to create hello.txt containing 'hello'. Use the tools only." }],
      model: String(free?.id ?? ""),
      mode: { agent: true },
      sessionId: sid,
      epoch: 0,
    }),
  });
  const body = await res.text();
  const usedWrite = body.includes('"name":"write_file"');
  ok("the agent calls a tool", usedWrite, body.slice(0, 300));
  const mem = await call("GET", `/api/agent-session?session=${sid}`);
  ok("the memory of the turn is kept", mem.json?.found === true, mem.text);
  const files = await call("GET", `/api/sessions/${sid}/files`);
  ok("the file the agent wrote is in the workspace", (files.json?.files ?? []).some((f) => f.path === "hello.txt"), files.text);
} else {
  console.log("\nan agent turn\n  SKIP  (pass --agent to run it)");
}

/* ------------------------------------------------------------------ cleanup */
await call("DELETE", `/api/projects/${projectId}`);

console.log(`\n${results.length - failed}/${results.length} checks passed.`);
if (failed) {
  console.log(`${failed} check(s) failed.\n`);
  process.exit(1);
}
console.log("Everything works.\n");
