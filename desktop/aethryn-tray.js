#!/usr/bin/env node
/*
 * Aethryn desktop tray launcher  –  by Samir Uddin Ahmed
 * Starts the Aethryn server in the background, shows a system-tray icon and
 * lets you: Open the app window · Open in browser · Copy gateway URL · Exit completely.
 *
 *   npm run build            (once)
 *   node desktop/aethryn-tray.js
 */
const { spawn, exec } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.resolve(__dirname, "..");
const PORT = process.env.PORT || "3000";
const URL_ = `http://localhost:${PORT}`;
let server = null;
let quitting = false;

function ping() {
  return new Promise((res) => {
    const r = http.get(`${URL_}/api/health`, (resp) => { resp.resume(); res(resp.statusCode === 200); });
    r.on("error", () => res(false));
    r.setTimeout(1500, () => { r.destroy(); res(false); });
  });
}

async function startServer() {
  if (await ping()) { console.log("[aethryn] server already running – attaching."); return; }
  const hasBuild = fs.existsSync(path.join(ROOT, ".next", "BUILD_ID"));
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = hasBuild ? ["run", "start"] : ["run", "dev"];
  console.log(`[aethryn] starting server (${args.join(" ")}) on port ${PORT}…`);
  server = spawn(npm, args, { cwd: ROOT, env: { ...process.env, PORT }, stdio: "ignore", shell: process.platform === "win32", detached: false, windowsHide: true });
  server.on("exit", () => { if (!quitting) { console.log("[aethryn] server exited"); } });
}

function openApp() {
  const p = process.platform;
  const candidates = p === "win32"
    ? ['start "" msedge --app=' + URL_, 'start "" chrome --app=' + URL_, 'start "" ' + URL_]
    : p === "darwin"
      ? [`open -na "Google Chrome" --args --app=${URL_}`, `open -na "Microsoft Edge" --args --app=${URL_}`, `open ${URL_}`]
      : [`google-chrome --app=${URL_}`, `chromium --app=${URL_}`, `microsoft-edge --app=${URL_}`, `xdg-open ${URL_}`];
  const tryNext = (i) => { if (i >= candidates.length) return; exec(candidates[i], (err) => { if (err) tryNext(i + 1); }); };
  tryNext(0);
}
function openBrowser() {
  const cmd = process.platform === "win32" ? `start "" ${URL_}` : process.platform === "darwin" ? `open ${URL_}` : `xdg-open ${URL_}`;
  exec(cmd, () => {});
}

function shutdown(tray) {
  quitting = true;
  try { tray && tray.kill(false); } catch {}
  if (server && server.pid) {
    try {
      if (process.platform === "win32") exec(`taskkill /pid ${server.pid} /T /F`);
      else { process.kill(server.pid, "SIGTERM"); }
    } catch {}
  }
  setTimeout(() => process.exit(0), 600);
}

(async () => {
  await startServer();
  let SysTray;
  try { SysTray = require("systray2").default || require("systray2"); } catch (e) {
    console.error("[aethryn] systray2 is not installed (run `npm install`). Running without tray; press Ctrl+C to exit.");
    openApp();
    process.on("SIGINT", () => shutdown(null));
    return;
  }
  const icon = fs.readFileSync(path.join(__dirname, process.platform === "win32" ? "icon.ico" : "icon.png")).toString("base64");
  const items = {
    open: { title: "Open Aethryn", tooltip: "Open the app window", enabled: true },
    browser: { title: "Open in browser", tooltip: "Open in default browser", enabled: true },
    copy: { title: `Gateway: ${URL_}/v1`, tooltip: "Aethryn gateway endpoint", enabled: false },
    exit: { title: "Exit Aethryn completely", tooltip: "Stop the server and quit", enabled: true },
  };
  const tray = new SysTray({
    menu: { icon, isTemplateIcon: process.platform === "darwin", title: "", tooltip: "Aethryn – running", items: [items.open, items.browser, SysTray.separator, items.copy, SysTray.separator, items.exit] },
    debug: false,
    copyDir: true,
  });
  tray.onClick((action) => {
    if (action.item.title === items.open.title) openApp();
    else if (action.item.title === items.browser.title) openBrowser();
    else if (action.item.title === items.exit.title) shutdown(tray);
  });
  process.on("SIGINT", () => shutdown(tray));
  process.on("SIGTERM", () => shutdown(tray));
  for (let i = 0; i < 60 && !(await ping()); i++) await new Promise((r) => setTimeout(r, 1000));
  console.log(`[aethryn] ready at ${URL_} – tray icon active.`);
  openApp();
})();
