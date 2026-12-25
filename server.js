// HQ's HTTP server.
//
// Next.js serves the UI and every /api route, but it cannot own the listener:
// HQ needs a WebSocket upgrade hook (/api/os/ws for the agent stream and
// /api/os/voice for binary 16k PCM), a sherpa-onnx worker thread, cron and
// vault-watcher singletons that must start exactly once, and an agent kernel
// whose sessions live in memory across requests. Next route handlers are
// lazily evaluated and HMR-reloaded, so none of that can live inside them.
//
// So this file owns the server and mounts Next as a request handler. One
// process, one port (8787), in dev and in production alike — which is what
// lets every WebSocket client keep dialling `location.host` unchanged, and
// keeps electron/main.js pointing at a single thing.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import next from 'next';
import 'dotenv/config';

// Migrations run before anything can serve a request, and fail loud at boot.
// (Ordering preserved from the old backend/server.js:17-18.)
import { db } from './backend/db.js';
import './backend/os/db.js';

import { attachOsWebSocket } from './backend/os/ws.js';
import { startScheduler } from './backend/lib/scheduler.js';
import { startupBackup } from './backend/lib/backup.js';
import { guardApi, guardHttp } from './backend/net-guard.js';
import { isLocked, touchActivity } from './backend/os/lock.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
// Bind address. Default = this machine only (v1.6.2). Set HQ_HOST=0.0.0.0 to
// open HQ to the network ("open on your phone"): then every device on it can
// reach HQ, which boot announces. The net-guard (Origin/Host checks) defends
// the browser attack surface either way.
const HOST = process.env.HQ_HOST || '127.0.0.1';
const dev = process.env.NODE_ENV !== 'production';

// TEST-ONLY. The parity gate (backend/test/api-gate.test.js) compares this
// stack against a harness that runs no background subsystems at all. Left on,
// they mutate life data underneath the comparison and report differences that
// are theirs, not the code's:
//   scheduler → flips occurrences to `pending`, sets reminder_fired, raises
//               notifications
//   backup    → writes files that /api/data/backups then lists
//   vault     → indexes the real Obsidian vault (notes: 8 vs 0) AND emits a
//               `vault` startup event, which shifts every os_events id
//   voice     → makes /api/os/health report voice_running: true
// Never set this in normal use: it silently disables reminders and backups.
const TEST_MODE = process.env.HQ_DISABLE_JOBS === '1';

function lanIP() {
  for (const ifs of Object.values(os.networkInterfaces())) {
    for (const i of ifs || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return null;
}

const app = next({ dev, dir: root });
const handle = app.getRequestHandler();

// The Jarvis face model, served live from the source dir so the user can drop
// in a new alfred.glb without a rebuild. A missing file 404s here rather than
// falling through to Next's catch-all, so the loader keeps its stand-in.
// (Was backend/server.js:97-98.)
const MODELS_DIR = path.join(root, 'frontend', 'public', 'models');
const MODEL_TYPES = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'text/plain',
  '.md': 'text/markdown',
};

async function serveModel(req, res, pathname) {
  const rel = decodeURIComponent(pathname.slice('/models/'.length));
  const file = path.join(MODELS_DIR, rel);
  // Path traversal guard: resolve and confirm we are still inside MODELS_DIR.
  if (!file.startsWith(MODELS_DIR + path.sep)) {
    res.statusCode = 403;
    return res.end();
  }
  try {
    const body = await readFile(file);
    res.setHeader('Content-Type', MODEL_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.end();
  }
}

await app.prepare();

const server = createServer((req, res) => {
  // First gate: refuse cross-origin / rebound requests before any handler
  // (or the model server, or Next) sees them. Everything from HQ's own origins
  // — localhost, this machine's LAN IPs, HQ_ALLOWED_HOSTS — passes untouched.
  const verdict = guardHttp(req);
  if (!verdict.ok) {
    res.statusCode = verdict.code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: verdict.reason }));
  }
  // "//" is no address, and parsing it throws: one bad link must not cost the server.
  if (!URL.canParse(req.url, 'http://localhost')) {
    res.statusCode = 400;
    return res.end();
  }
  const { pathname } = new URL(req.url, 'http://localhost');
  // Next answers under /_next/data/<build>/api/ too once a proxy.js exists, and no check
  // for /api/ below would see it. HQ needs nothing under /_next/ but its scripts and styles.
  if (pathname.startsWith('/_next/') && !pathname.startsWith('/_next/static/')) {
    res.statusCode = 404;
    return res.end();
  }

  if (pathname.startsWith('/api/')) {
    // An /api answer is data, never a page of HQ. Several routes pass on what
    // another site sent, and that must not run as HQ if a browser is made to
    // open it: `sandbox` gives such a document no scripts and no origin.
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Only HQ's own pages (and programs that are not browsers) may ask.
    const asker = guardApi(req);
    if (!asker.ok) {
      res.statusCode = asker.code;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ error: asker.reason }));
    }
  }

  // Second gate: the lock screen. Enforced HERE, on the server, rather than by
  // the React overlay alone — an overlay is a picture of a lock, and anything
  // that talks to /api directly (another tab, curl, a stale service worker)
  // would walk straight past it.
  //
  // Only /api/* is gated. The document, JS, CSS and fonts must keep serving or
  // the lock screen itself cannot render, and static assets leak nothing —
  // every byte of the user's actual data comes through /api.
  if (pathname.startsWith('/api/')) {
    // /api/os/lock is the way OUT of the lock and can never be gated by it.
    // Both forms matter: the route itself has no trailing slash, so a bare
    // startsWith('/api/os/lock/') would gate the very endpoint that unlocks —
    // locking the user out permanently with no way to reach the unlock verb.
    const isLockRoute = pathname === '/api/os/lock' || pathname.startsWith('/api/os/lock/');
    // /api/health answers while locked too: electron/main.js and shell/webview.mjs
    // wait for its 200 before they open a window, so with the lock on HQ could not
    // be opened in its own app. It says {ok, app, time}, none of the user's data.
    if (!isLockRoute && pathname !== '/api/health' && isLocked()) {
      res.statusCode = 423; // Locked
      res.setHeader('content-type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({ error: 'HQ is locked', locked: true }));
    }
    // Only a person restarts the idle countdown: a click, a key or the wheel in an
    // HQ window (app/(app)/layout.jsx says so with this header), or a spoken
    // sentence. A request by itself does not count: the alert bell, the weather and
    // the live map ask on a clock, and while those counted, an open window never locked.
    if (req.headers['x-hq-input'] === '1') touchActivity();
  }

  if (pathname.startsWith('/models/')) return serveModel(req, res, pathname);
  return handle(req, res);
});

// One upgrade router for every WebSocket route — see backend/os/ws.js for why
// two WebSocketServers on one http server cannot both answer upgrades.
//
// The second argument matters: Next runs its dev HMR client over a WebSocket on
// THIS server, and anything we don't hand to it gets closed. Without this the
// dev client never connects and the app never hydrates — every page renders as
// frozen server HTML.
attachOsWebSocket(server, app.getUpgradeHandler(), isLocked);

server.listen(PORT, HOST, () => {
  console.log(`\n  HQ ready → http://localhost:${PORT}`);
  const ip = lanIP();
  const onAllInterfaces = HOST === '0.0.0.0' || HOST === '::';
  if (onAllInterfaces && ip) {
    console.log(`  on your network → http://${ip}:${PORT}  (open on your phone)`);
    console.log(
      '  ⚠ reachable by any device on this network — the Origin/Host guard blocks\n' +
      '    browser cross-site access, but not a deliberate LAN client. Remove\n' +
      '    HQ_HOST to keep HQ on this machine only.\n'
    );
  } else if (!onAllInterfaces) {
    console.log(`  bound to ${HOST} only (HQ_HOST) — not reachable from other devices\n`);
  } else {
    console.log('');
  }

  // Announce the security posture at every boot — powerful surfaces must never
  // be silently armed. (Preserved verbatim from backend/server.js:124-144.)
  import('./backend/os/config.js').then(({ getOsConfig }) => {
    const c = getOsConfig();
    const sys = c.agent.system;
    // Lite mode is a whole posture of its own — say so plainly rather than
    // printing a row of "off"s that look like a misconfiguration.
    if (c.agent.enabled === false) {
      console.log('  posture: LITE — the AI is off ([agent] enabled = false). No agent, no voice, no brain.');
      console.log('           Turn it on in Spidey Settings, or run `npm run os:model` for the free local brain.\n');
      return;
    }
    console.log(
      `  posture: voice ${c.voice.enabled ? 'on' : 'off'} · web ${c.agent.web.enabled ? 'on' : 'off'}` +
        ` · system ${sys.enabled ? 'ON' : 'off'}` +
        (sys.enabled ? ` (write ${sys.allow_write ? 'ON' : 'off'}, exec ${sys.allow_exec ? 'ON' : 'off'})` : '') +
        (c.protocols?.deadman?.enabled
          ? ` · deadman ARMABLE-BY-VOICE (${c.protocols.deadman.scope === 'all' ? 'all' : 'data'})`
          : '')
    );
    if (sys.enabled && sys.allow_exec) {
      console.log('  ⚠ system exec is ENABLED — Jarvis can run commands (confirmed + clean-session only).');
    }
    if (c.protocols?.deadman?.enabled) {
      console.log(
        '  ⚠ Deadman protocol is ENABLED — the spoken phrase "Activate Deadman Protocol" + "Confirm Deadman" will erase HQ data (voice-only, no API/agent path).'
      );
    }
    console.log('');
  }).catch(() => {});

  if (TEST_MODE) {
    console.log('  ⚠ HQ_DISABLE_JOBS=1 — scheduler, backup, voice and vault are OFF (test mode).');
  } else {
    startupBackup();
    startScheduler();
  }
});

if (!TEST_MODE) {
  // Voice is opt-in: with voice.enabled = false this starts nothing at all.
  import('./backend/os/voice/index.js')
    .then((m) => m.startVoice(server))
    .catch((e) => console.warn('[os/voice] failed to start:', e.message));
  // Embedding host FIRST (embed-host.js is server-graph-only — Turbopack
  // traces fork() targets in bundled modules), then the vault bridge, whose
  // boot-time embed queue needs the host installed. No vault.path → no watcher.
  import('./backend/os/vault/embed-host.js')
    .then((m) => m.startEmbedderHost())
    .catch((e) => console.warn('[os/vault] embedder host failed:', e.message))
    .then(() => import('./backend/os/vault/index.js'))
    .then((m) => m.startVault())
    .catch((e) => console.warn('[os/vault] failed to start:', e.message));
}

function shutdown() {
  server.close();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export { server };
