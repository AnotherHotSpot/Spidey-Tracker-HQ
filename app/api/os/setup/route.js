// First-run setup wizard API.
//
// GET  -> everything the wizard needs to render: whether setup has been
//         completed, current profile values, Jarvis auth status, and the
//         state of the voice-model download.
// POST -> one step at a time, by `action`:
//   profile   { user_name, weather_location, weather_unit }
//   seed      load the fictional sample data (spawns backend/seed.js)
//   jarvis    { mode: 'subscription' | 'api' | 'skip', api_key? }
//   models    start the voice-model download (spawns the os:models script)
//   voice     { enabled } — flip [voice] enabled in os.toml (takes effect next launch)
//   complete  mark setup done; the shell stops redirecting to /setup
//
// Everything here is same-origin local traffic (net-guard vets Origin/Host
// before any route runs), and the wizard only writes through the same
// allow-listed paths the Settings UI uses.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSetting, setSetting } from '@/backend/db';
import { setConfigValue } from '@/backend/os/config';
import { llmConfigured, billingMode } from '@/backend/os/llm/client';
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
      configured: llmConfigured(),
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
