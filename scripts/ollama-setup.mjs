#!/usr/bin/env node
// One command to give HQ a free, fully-local brain: `npm run os:model`.
//
// HQ ships pointed at a local Ollama (see [llm.fallback] in config/os.toml).
// This script does the "boot up + download the right model" part:
//   1. find Ollama — or, best effort, install it (winget / brew / the official
//      install script); if that can't run, print the one-line instructions and
//      stop cleanly.
//   2. make sure the Ollama server is up (start it detached if not).
//   3. pick the model that fits this machine's RAM (or take one as an argument).
//   4. pull it, streaming progress.
//   5. record the choice in config/os.toml so the agent lane targets exactly
//      what we pulled.
//
// Everything here is best effort and idempotent: re-run any time, it skips what
// is already done. Nothing about your data leaves the machine.
//
// Usage:
//   npm run os:model                 # auto-size the model to your RAM
//   npm run os:model -- llama3.2:3b  # force a specific model tag
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { totalmem, platform } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = platform() === 'win32';
const IS_MAC = platform() === 'darwin';

const say = (m) => console.log(`  ${m}`);
const die = (m) => { console.error(`\n  ${m}\n`); process.exit(1); };
// Portable synchronous sleep with no dependencies and no child process.
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// granite4.1:8b won HQ's tool-calling bake-off; it needs ~8-12 GB free to run
// comfortably. Under that, llama3.2:3b actually fits. Override with an arg.
function pickModel() {
  const arg = process.argv[2];
  if (arg) return arg;
  const gb = totalmem() / 1024 ** 3;
  return gb >= 12 ? 'granite4.1:8b' : 'llama3.2:3b';
}

// winget installs ollama.exe to a fixed per-user dir, but PATH only updates for
// NEW shells — resolve the binary explicitly so a just-installed Ollama works
// without reopening the terminal.
function ollamaBin() {
  const onPath = spawnSync(IS_WIN ? 'where' : 'which', ['ollama'], { encoding: 'utf8' });
  if (onPath.status === 0 && onPath.stdout.trim()) return 'ollama';
  const candidates = IS_WIN
    ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')]
    : ['/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', `${process.env.HOME || ''}/.local/bin/ollama`];
  return candidates.find((p) => p && existsSync(p)) || null;
}

function tryInstallOllama() {
  say('Ollama not found — attempting to install it...');
  try {
    if (IS_WIN) {
      const w = spawnSync('winget', ['install', '-e', '--id', 'Ollama.Ollama',
        '--silent', '--accept-package-agreements', '--accept-source-agreements'],
        { stdio: 'inherit' });
      if (w.status === 0) return ollamaBin();
    } else if (IS_MAC) {
      const brew = spawnSync('which', ['brew'], { encoding: 'utf8' });
      if (brew.status === 0) {
        const b = spawnSync('brew', ['install', 'ollama'], { stdio: 'inherit' });
        if (b.status === 0) return ollamaBin();
      }
    } else {
      // Linux — the official installer is a single curl|sh.
      const c = spawnSync('bash', ['-c', 'curl -fsSL https://ollama.com/install.sh | sh'],
        { stdio: 'inherit' });
      if (c.status === 0) return ollamaBin();
    }
  } catch { /* fall through to instructions */ }
  return null;
}

// `ollama pull` and the API need the server running. `ollama list` is the cheap
// probe; if it fails, start `ollama serve` detached and wait for it to answer.
function ensureServer(bin) {
  const up = () => spawnSync(bin, ['list'], { timeout: 5000 }).status === 0;
  if (up()) return true;
  say('Starting the Ollama server...');
  try {
    const serve = spawn(bin, ['serve'], { detached: true, stdio: 'ignore' });
    serve.unref();
  } catch { /* the pull below will surface the real error */ }
  for (let i = 0; i < 20; i++) {
    sleep(1000);
    if (up()) return true;
  }
  return up();
}

function hasModel(bin, model) {
  const r = spawnSync(bin, ['list'], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0) return false;
  // `ollama list` prints "granite4.1:8b   <id>  <size> ..." — match the tag at
  // line start, tolerant of an implicit :latest.
  const base = model.replace(/:latest$/, '');
  return String(r.stdout).split(/\r?\n/).some((l) => {
    const tag = l.split(/\s+/)[0] || '';
    return tag === model || tag === base || tag === `${base}:latest`;
  });
}

// Point HQ's fallback lane at exactly what we pulled, and — because running
// this command IS the request for an AI — clear lite mode if it was set. That
// makes `npm run os:model` the single command that takes a lite install to a
// working agent, with nothing to edit by hand.
// The example ships with model = "granite4.1:8b"; only the smaller pick needs
// an override written.
function recordModel(model) {
  const cfg = path.join(ROOT, 'config', 'os.toml');
  const example = path.join(ROOT, 'config', 'os.toml.example');
  try {
    if (!existsSync(cfg) && existsSync(example)) copyFileSync(example, cfg);
    if (!existsSync(cfg)) return; // nothing to write into; defaults already enable ollama
    let toml = readFileSync(cfg, 'utf8');
    if (/^\s*model\s*=/m.test(toml)) {
      toml = toml.replace(/^\s*#?\s*model\s*=.*$/m, `model = "${model}"`);
    } else {
      toml = toml.replace(/(\[llm\.fallback\][^\[]*)/, `$1model = "${model}"\n`);
    }
    // Scoped to the [agent] block so it can never hit [llm.fallback] enabled,
    // [voice] enabled, or any other section's identically-named key.
    const agent = toml.match(/(^|\n)\[agent\]\r?\n([\s\S]*?)(?=\n\[|$)/);
    if (agent && /^\s*enabled\s*=\s*false/m.test(agent[2])) {
      toml = toml.replace(agent[0], agent[0].replace(/^\s*enabled\s*=\s*false.*$/m, 'enabled = true'));
      say('Lite mode cleared — [agent] enabled = true. Restart HQ to see Spidey.');
    }
    writeFileSync(cfg, toml, 'utf8');
    say(`Recorded model "${model}" in config/os.toml.`);
  } catch (e) {
    say(`(Could not update config/os.toml automatically: ${e.message})`);
    say(`Set [llm.fallback] model = "${model}" by hand if the agent can't find it.`);
  }
}

// --------------------------------------------------------------------------
console.log('\n  HQ — local model setup (Ollama)\n  -------------------------------');

let bin = ollamaBin();
if (!bin) bin = tryInstallOllama();
if (!bin) {
  die([
    'Could not find or install Ollama automatically.',
    'Install it (free) and re-run `npm run os:model`:',
    '  •  Download:  https://ollama.com/download',
    IS_WIN ? '  •  Windows:   winget install Ollama.Ollama'
      : IS_MAC ? '  •  macOS:     brew install ollama'
        : '  •  Linux:     curl -fsSL https://ollama.com/install.sh | sh',
  ].join('\n  '));
}
say(`Using Ollama at: ${bin}`);

if (!ensureServer(bin)) {
  die('The Ollama server did not come up. Start it with `ollama serve` and re-run this command.');
}

const model = pickModel();
if (hasModel(bin, model)) {
  say(`Model "${model}" is already installed — nothing to download.`);
  recordModel(model);
} else {
  const gb = Math.round(totalmem() / 1024 ** 3);
  say(`Detected ~${gb} GB RAM → pulling "${model}" (this is a few GB; grab a coffee)...\n`);
  const pull = spawnSync(bin, ['pull', model], { stdio: 'inherit' });
  if (pull.status !== 0) {
    die(`\`ollama pull ${model}\` failed. Check your connection and re-run \`npm run os:model\`.`);
  }
  recordModel(model);
  console.log('');
  say(`Done. HQ's agent will use "${model}" locally — no account, nothing leaves your machine.`);
}

console.log('\n  Prefer Claude, OpenAI, or Gemini instead? See docs/SETUP.md → "Choosing the brain".\n');
