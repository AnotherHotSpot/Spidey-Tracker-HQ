// First-run setup wizard API.
//
// GET  -> everything the wizard needs to render: whether setup has been
//         completed, current profile values, Jarvis auth status, and the
//         state of the voice-model download.
// POST -> one step at a time, by `action`:
//   profile   { user_name, weather_location, weather_unit }
//   seed      load the fictional sample data (spawns backend/seed.js)
//   jarvis    { mode: 'subscription' | 'api' | 'local' | 'skip', api_key? }
//   models    start the voice-model download (spawns the os:models script)
//   voice     { enabled } — flip [voice] enabled in os.toml (takes effect next launch)
//   complete  mark setup done; the shell stops redirecting to /setup
//
// Everything here is same-origin local traffic (net-guard vets Origin/Host
// before any route runs), and the wizard only writes through the same
// allow-listed paths the Settings UI uses.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSetting, setSetting } from '@/backend/db';
import { setConfigValue } from '@/backend/os/config';
import { claudeConfigured, billingMode } from '@/backend/os/llm/client';
import { MODELS, MODELS_DIR } from '@/backend/os/voice/download-models.mjs';
import { faceStatus } from '@/backend/lib/face-model';
import { singleton } from '@/backend/runtime';
import { jsonControlPlane, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// app/api/os/setup -> four levels up to the project root (same import.meta
// convention as backend/db.js — webpack rewrites it to the source path).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

// The models download runs once per process; its state lives in the runtime
// singleton so the Next route graph and the server graph share one copy.
const dl = singleton('setup.models', () => ({ running: false, done: false, error: null, log: [] }));

// Same deal for the local-model (Ollama) pull the "local" Jarvis choice starts.
const pull = singleton('setup.ollama', () => ({ running: false, done: false, error: null, log: [] }));

// Which Ollama model fits this machine. granite4.1:8b is the vetted
// tool-calling default (the [llm.fallback] preset); machines under ~12 GB RAM
// get a 3B that actually fits, and the wizard writes that override into
// os.toml so the lane and the pulled model can never disagree.
function pickLocalModel() {
  const gb = os.totalmem() / 1024 ** 3;
  return gb >= 12 ? 'granite4.1:8b' : 'llama3.2:3b';
}

// Windows: winget puts ollama.exe in a fixed per-user dir but PATH only
// updates for NEW processes — resolve the binary explicitly so a just-installed
// Ollama works without relaunching HQ.
function ollamaBin() {
  if (process.platform === 'win32') {
    const direct = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe');
    if (existsSync(direct)) return direct;
  }
  return 'ollama';
}

function ollamaState() {
  const model = pickLocalModel();
  try {
    const r = spawnSync(ollamaBin(), ['list'], { encoding: 'utf8', timeout: 4000 });
    if (r.error || r.status !== 0) {
      // Binary present but the server may be down; `--version` works serverless.
      const v = spawnSync(ollamaBin(), ['--version'], { encoding: 'utf8', timeout: 4000 });
      return { installed: !v.error && v.status === 0, model, model_present: false };
    }
    const present = String(r.stdout || '').split(/\r?\n/).some((l) => l.startsWith(model));
    return { installed: true, model, model_present: present };
  } catch {
    return { installed: false, model, model_present: false };
  }
}

// `ollama pull` needs the server up; a brew/CLI install doesn't autostart one.
// Detached spawn so it outlives this request either way.
function startModelPull(model) {
  if (pull.running) return;
  pull.running = true;
  pull.done = false;
  pull.error = null;
  pull.log = [];
  const probe = spawnSync(ollamaBin(), ['list'], { timeout: 4000 });
  if (probe.error || probe.status !== 0) {
    try {
      const serve = spawn(ollamaBin(), ['serve'], { detached: true, stdio: 'ignore' });
      serve.unref();
    } catch { /* pull below will surface the real problem */ }
  }
  const child = spawn(ollamaBin(), ['pull', model], { stdio: ['ignore', 'pipe', 'pipe'] });
  const feed = (chunk) => {
    for (const l of String(chunk).split(/\r?\n/)) {
      if (l.trim()) pull.log.push(l.trim());
    }
    if (pull.log.length > 200) pull.log = pull.log.slice(-100);
  };
  child.stdout.on('data', feed);
  child.stderr.on('data', feed);
  child.on('error', (e) => {
    pull.running = false;
    pull.error = `Could not run ollama: ${e.message}`;
  });
  child.on('close', (code) => {
    pull.running = false;
    if (code === 0) pull.done = true;
    else pull.error ||= `ollama pull exited with code ${code}`;
  });
}

function hasModels() {
  return Object.values(MODELS).every((spec) =>
    spec.archive
      ? existsSync(path.join(MODELS_DIR, spec.dir, spec.check))
      : existsSync(path.join(MODELS_DIR, spec.file))
  );
}

function status() {
  return {
    complete: getSetting('setup_complete', '') === '1',
    user_name: getSetting('user_name', ''),
    weather_location: getSetting('weather_location', ''),
    weather_unit: getSetting('weather_unit', 'f'),
    jarvis: {
      // Claude-lane state specifically: the default-on local fallback lane
      // would make an any-lane check ("llmConfigured") read true on every
      // machine, which the wizard would misrender as "✓ login detected".
      configured: claudeConfigured(),
      billing: billingMode(),
      has_api_key: Boolean(process.env.ANTHROPIC_API_KEY),
    },
    models: {
      present: hasModels(),
      running: dl.running,
      done: dl.done,
      error: dl.error,
      log: dl.log.slice(-12),
    },
    ollama: {
      ...ollamaState(),
      pulling: pull.running,
      pulled: pull.done,
      pull_error: pull.error,
      log: pull.log.slice(-8),
    },
    face: faceStatus(),
  };
}

export async function GET() {
  return jsonControlPlane(status());
}

// Write ANTHROPIC_API_KEY into .env (create or update in place) and export it
// to this process so Jarvis works without a restart. The key itself never
// lands in the DB or any response.
function saveApiKey(key) {
  const envPath = path.join(root, '.env');
  let text = '';
  try { text = readFileSync(envPath, 'utf8'); } catch { /* fresh install — create it */ }
  const line = `ANTHROPIC_API_KEY=${key}`;
  if (/^ANTHROPIC_API_KEY=.*$/m.test(text)) {
    text = text.replace(/^ANTHROPIC_API_KEY=.*$/m, line);
  } else {
    text = text ? `${text.replace(/\n*$/, '\n')}${line}\n` : `${line}\n`;
  }
  writeFileSync(envPath, text, 'utf8');
  process.env.ANTHROPIC_API_KEY = key;
}

function startModelsDownload() {
  if (dl.running || hasModels()) return;
  dl.running = true;
  dl.done = false;
  dl.error = null;
  dl.log = [];
  const child = spawn(process.execPath, ['backend/os/voice/download-models.mjs'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const feed = (chunk) => {
    for (const l of String(chunk).split(/\r?\n/)) {
      if (l.trim()) dl.log.push(l.trim());
    }
    if (dl.log.length > 200) dl.log = dl.log.slice(-200);
  };
  child.stdout.on('data', feed);
  child.stderr.on('data', feed);
  child.on('close', (code) => {
    dl.running = false;
    dl.done = code === 0 && hasModels();
    if (!dl.done) dl.error = `download exited with code ${code} — see the log`;
  });
  child.on('error', (e) => {
    dl.running = false;
    dl.error = e.message;
  });
}

function runSeed() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['backend/seed.js'], { cwd: root, stdio: 'ignore' });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`seed exited ${code}`))));
    child.on('error', reject);
  });
}

export async function POST(req) {
  const b = await body(req);
  switch (b.action) {
    case 'profile': {
      const name = String(b.user_name || '').trim();
      if (name) setSetting('user_name', name);
      setSetting('weather_location', String(b.weather_location || '').trim());
      setSetting('weather_unit', String(b.weather_unit || 'f').toLowerCase() === 'c' ? 'c' : 'f');
      return jsonControlPlane(status());
    }
    case 'seed': {
      try { await runSeed(); } catch (e) { return err(e.message, 500); }
      return jsonControlPlane(status());
    }
    case 'jarvis': {
      const mode = b.mode;
      if (mode === 'api') {
        const key = String(b.api_key || '').trim();
        if (!key.startsWith('sk-ant-')) return err('That does not look like an Anthropic API key (sk-ant-…).');
        saveApiKey(key);
        setConfigValue('llm.prefer', 'api');
      } else if (mode === 'subscription') {
        setConfigValue('llm.prefer', 'subscription');
      } else if (mode === 'local') {
        // [llm.fallback] ships enabled in mode "auto" pointed at a local
        // Ollama, so with no Claude login the agent lands there on its own.
        // What's left: size the model to this machine, record the override so
        // the lane targets exactly what we pull, and start the pull.
        setConfigValue('llm.prefer', 'subscription');
        const st = ollamaState();
        if (st.model !== 'granite4.1:8b') setConfigValue('llm.fallback.model', st.model);
        if (st.installed && !st.model_present) startModelPull(st.model);
      } else if (mode !== 'skip') {
        return err(`Unknown jarvis mode '${mode}'.`);
      }
      setSetting('setup_jarvis', mode);
      return jsonControlPlane(status());
    }
    case 'models': {
      startModelsDownload();
      return jsonControlPlane(status());
    }
    case 'voice': {
      setConfigValue('voice.enabled', b.enabled === true);
      return jsonControlPlane(status());
    }
    case 'complete': {
      setSetting('setup_complete', '1');
      return jsonControlPlane(status());
    }
    default:
      return err(`Unknown action '${b.action}'.`);
  }
}
