#!/usr/bin/env node
// HQ's optional AI packages, installed on demand instead of on every install.
//
// WHY THIS EXISTS
// Four npm packages exist only to serve HQ's AI, and together they are about
// half of node_modules:
//
//   @anthropic-ai/claude-agent-sdk   ~250 MB   the Claude lane, only
//   kokoro-js                        ~375 MB   voice TTS (bundles onnxruntime)
//   @huggingface/transformers        ~350 MB   vault embeddings (ditto)
//   sherpa-onnx-node                  ~22 MB   voice wake word / STT / VAD
//
// None of them is needed to RUN HQ, and none is needed for the default agent
// either: the shipped brain is a local Ollama reached over plain fetch. The
// Claude lane and voice are both already explicit opt-ins, so their packages
// are too — `dependencies` in package.json carries neither, and the specs live
// in `hqOptionalDependencies` (npm ignores that field; this script reads it).
//
// Net effect: every install is ~1 GB smaller, and a lite install never
// downloads a byte of AI at all.
//
// WHY `ensure` EXISTS
// The one-line installer updates HQ by copying the repo over your folder,
// which replaces package.json. A plain `npm install` after that would prune
// packages installed here as extraneous — silently breaking a working voice
// setup on update. So the installers call `ensure` afterwards: it looks at
// what this machine is actually configured for and puts back exactly that.
//
// Usage:
//   node scripts/ai-deps.mjs claude    # the Claude Agent SDK
//   node scripts/ai-deps.mjs voice     # the three voice/embedding packages
//   node scripts/ai-deps.mjs ensure    # whatever this machine's config implies
//   node scripts/ai-deps.mjs check     # report only, install nothing (exit 1 if missing)
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = createRequire(path.join(ROOT, 'index.js'));
const say = (m) => console.log(`  ${m}`);

const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const GROUPS = manifest.hqOptionalDependencies || {};

/** Is a package resolvable from the project root? */
function installed(name) {
  try { require_.resolve(name); return true; } catch { return false; }
}

/** "name@^1.2.3" -> "name" */
const bare = (spec) => (spec.startsWith('@') ? '@' + spec.slice(1).split('@')[0] : spec.split('@')[0]);

/**
 * Install a group, skipping it entirely when every package is already there.
 *
 * --no-save on purpose: these are per-machine additions, and writing them into
 * a tracked package.json would show up as a spurious diff in every clone. The
 * cost is that a later bare `npm install` prunes them, which is precisely what
 * `ensure` undoes.
 */
function install(group) {
  const specs = GROUPS[group];
  if (!specs) { console.error(`  Unknown group "${group}". Known: ${Object.keys(GROUPS).join(', ')}`); process.exit(1); }
  const missing = specs.filter((s) => !installed(bare(s)));
  if (!missing.length) { say(`${group}: already installed.`); return true; }

  say(`${group}: installing ${missing.map(bare).join(', ')} (a few hundred MB, one time)...`);
  const r = spawnSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--loglevel=error', ...missing], {
    cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32',
  });
  if (r.status !== 0) {
    say(`${group}: install FAILED. Re-run \`node scripts/ai-deps.mjs ${group}\` when you have a connection.`);
    return false;
  }
  say(`${group}: done.`);
  return true;
}

// ---- what does this machine actually want? ---------------------------------

const readToml = () => {
  try { return readFileSync(path.join(ROOT, 'config', 'os.toml'), 'utf8'); } catch { return ''; }
};

/** Voice is wanted if it's switched on, or if its model files are already down. */
function wantsVoice() {
  if (/^\s*enabled\s*=\s*true/m.test((readToml().split('[voice]')[1] || '').split('\n[')[0] || '')) return true;
  return existsSync(path.join(ROOT, 'data', 'os', 'models'));
}

/** The Claude lane is wanted if a Claude Code login or an API key exists. */
function wantsClaude() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (home && existsSync(path.join(home, '.claude', '.credentials.json'))) return true;
  if (process.env.ANTHROPIC_API_KEY) return true;
  try { return /^\s*ANTHROPIC_API_KEY\s*=\s*\S/m.test(readFileSync(path.join(ROOT, '.env'), 'utf8')); }
  catch { return false; }
}

/** Lite mode ([agent] enabled = false) wants none of it. */
function aiOff() {
  const agentBlock = (readToml().split('\n[agent]')[1] || '').split('\n[')[0] || '';
  return /^\s*enabled\s*=\s*false/m.test(agentBlock);
}

// ---------------------------------------------------------------------------

const mode = process.argv[2] || 'ensure';

if (mode === 'check') {
  let allThere = true;
  for (const [group, specs] of Object.entries(GROUPS)) {
    for (const spec of specs) {
      const ok = installed(bare(spec));
      if (!ok) allThere = false;
      console.log(`  ${ok ? '✓' : '·'} ${bare(spec)}  (${group})`);
    }
  }
  process.exit(allThere ? 0 : 1);
}

if (mode === 'ensure') {
  if (aiOff()) { say('AI is off in config/os.toml (lite mode) — no AI packages needed.'); process.exit(0); }
  const wanted = [wantsVoice() && 'voice', wantsClaude() && 'claude'].filter(Boolean);
  if (!wanted.length) { say('Nothing to restore — no voice setup and no Claude login on this machine.'); process.exit(0); }
  let ok = true;
  for (const g of wanted) ok = install(g) && ok;
  process.exit(ok ? 0 : 1);
}

process.exit(install(mode) ? 0 : 1);
