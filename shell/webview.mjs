// Lightweight desktop shell for HQ — the WebView2 alternative to Electron.
//
// Instead of bundling a ~150 MB Chromium (what Electron does), this reuses the
// Microsoft Edge / WebView2 engine already installed on Windows and opens the
// app in a chromeless "app mode" window (msedge.exe --app=…). Same Next.js app,
// same server.js backend on localhost, a fraction of the footprint and no
// bundled runtime to ship or update.
//
// Lifecycle mirrors electron/main.js: reuse a running server, else build (if
// needed) + spawn server.js in production, wait for health, open the window,
// and kill the server we started when the window closes.
//
// Why POLL for the window instead of trusting spawn().on('exit'): Edge app mode
// forks — the process we spawn can hand the window off to another msedge process
// and exit early (or exit while the window lives). So the reliable signal is
// "does an msedge process with OUR --app URL still exist?", checked on a timer.
// A first version tied teardown to the spawned PID; it left the server orphaned
// on 8787 after the window closed. Don't regress to that.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PORT || 8787;
const APP_URL = `http://localhost:${PORT}`;
const APP_FLAG = `--app=${APP_URL}`;
const HEALTH = `http://127.0.0.1:${PORT}/api/health`;

let server = null;
let weStartedServer = false;
let tornDown = false;

// --- the Edge/WebView2 engine ------------------------------------------------
// Prefer full Edge (msedge.exe) in --app mode. Its Chromium IS the same engine
// the WebView2 runtime uses; app mode gives a standalone, chrome-less window.
function findEdge() {
  const candidates = [
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

// Count live msedge windows launched with OUR --app URL. Command-line match, so
// the user's normal Edge browsing (different processes) never counts.
function appWindowCount() {
  const ps = `@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${APP_FLAG}*' }).Count`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
  return parseInt((r.stdout || '0').trim(), 10) || 0;
}

// --- server lifecycle --------------------------------------------------------
function ping() {
  return new Promise((resolve) => {
    const req = http.get(HEALTH, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForServer(timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await ping()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function ensureBuilt() {
  if (existsSync(path.join(root, '.next', 'BUILD_ID'))) return true;
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}

function startServer() {
  weStartedServer = true;
  server = spawn('node', ['--no-warnings=ExperimentalWarning', path.join(root, 'server.js')], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' },
    stdio: 'ignore',
  });
  server.on('error', (err) => console.error(`HQ: failed to launch the server with Node — ${err.message}`));
}

function killPid(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']);
    else process.kill(pid);
  } catch {
    /* ignore */
  }
}

// PID currently listening on our port (Windows). Fallback when the child PID we
// tracked no longer maps to the listener (the original orphan-server bug).
function pidOnPort() {
  const ps = `(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
  return parseInt((r.stdout || '').trim(), 10) || 0;
}

// Robust teardown: only ever touches a server WE started. Kill the child, then
// verify the port is actually free; if something we started still holds it, kill
// that too. Idempotent.
function stopServer() {
  if (!weStartedServer || tornDown) return;
  tornDown = true;
  if (server && server.pid) killPid(server.pid);
  const holder = pidOnPort();
  if (holder) killPid(holder);
}

async function ensureServer() {
  if (await ping()) return true; // reuse an already-running server (e.g. npm start)
  if (!ensureBuilt()) {
    console.error('HQ: no build found and `npm run build` failed.');
    return false;
  }
  startServer();
  return waitForServer();
}

async function main() {
  const edge = findEdge();
  if (!edge) {
    console.error('HQ: Microsoft Edge (WebView2 engine) was not found. Edge ships with Windows 10/11; or use `npm run app:electron`.');
    process.exit(1);
  }

  if (!(await ensureServer())) {
    console.error(`HQ: couldn't reach the server on port ${PORT}. Is the port free? Is Node installed?`);
    stopServer();
    process.exit(1);
  }

  // Dedicated profile: keeps this a separate browser instance (a shared profile
  // hands off to a running Edge) and persists the one-time mic grant + window
  // size across launches.
  const profile = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'HQ', 'webview-profile');
  mkdirSync(profile, { recursive: true });

  const args = [
    APP_FLAG,
    `--user-data-dir=${profile}`,
    '--window-size=1280,860',
    // Hands-free voice: let Jarvis speak / arm the mic on load without a click.
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
  ];
  spawn(edge, args, { stdio: 'ignore', detached: true }).unref();
  console.log(`HQ desktop (WebView2) → ${APP_URL}`);

  // Wait for the window to actually appear (Edge takes a moment), then watch it.
  const appeared = await (async () => {
    for (let i = 0; i < 20; i++) { // up to ~20s
      if (appWindowCount() > 0) return true;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  })();

  if (!appeared) {
    console.error('HQ: the Edge/WebView2 window did not open. Is Edge blocked by policy? Try `npm run app:electron`.');
    stopServer();
    process.exit(1);
  }

  // Poll: while our --app window exists, stay alive; when it's gone, tear down.
  const timer = setInterval(() => {
    if (appWindowCount() === 0) {
      clearInterval(timer);
      stopServer();
      process.exit(0);
    }
  }, 3000);
}

// Clean up the server if this launcher is terminated.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stopServer(); process.exit(0); });
process.on('exit', stopServer);

main();
