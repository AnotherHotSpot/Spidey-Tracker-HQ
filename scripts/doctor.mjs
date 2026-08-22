#!/usr/bin/env node
// `npm run doctor` — what this machine can run, what HQ put where, and what
// would be freed by removing it.
//
// Written for the two questions a new install actually raises:
//   "it won't build"          -> the Runtime section names the incompatibility
//                                instead of leaving a Next.js stack trace to
//                                interpret (a Mac on Node 23 hit exactly that:
//                                no FTS5 -> migration threw -> "Failed to
//                                collect page data for /api/attendance/[id]").
//   "where did it install?"   -> the Disk section, which is also the uninstall
//                                inventory (./uninstall.sh removes these).
//
// Dependency-free on purpose: it must run BEFORE `npm install` and on a broken
// install. Node builtins only, and it never opens the real database (opening
// it runs migrations — a diagnostic must not mutate what it is diagnosing).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NO_COLOR = process.env.NO_COLOR || !process.stdout.isTTY;
const c = (code, s) => (NO_COLOR ? s : `\x1b[${code}m${s}\x1b[0m`);
const dim = (s) => c('2', s);
const bold = (s) => c('1', s);
const red = (s) => c('31', s);
const green = (s) => c('32', s);
const yellow = (s) => c('33', s);

let problems = 0;
const ok = (label, note = '') => console.log(`    ${green('OK')}  ${label}${note ? dim('  ' + note) : ''}`);
const warn = (label, note = '') => console.log(`    ${yellow('!!')}  ${label}${note ? dim('  ' + note) : ''}`);
const bad = (label, note = '') => { problems++; console.log(`    ${red('XX')}  ${label}${note ? dim('  ' + note) : ''}`); };
const item = (label, value) => console.log(`    ${dim('·')}   ${label.padEnd(16)}${value}`);
const head = (t) => console.log(`\n  ${bold(t)}\n  ${dim('-'.repeat(t.length))}`);

// ---------------------------------------------------------------- runtime --

head('Runtime');

const [major, minor] = process.versions.node.split('.').map(Number);
// node:sqlite landed in 22.5 (flagged), unflagged in 22.13/23.4, and FTS5 was
// only switched on in 22.16 — so "new enough to import" and "new enough to
// work" are different lines. 24 LTS clears both without qualification.
if (major >= 24) ok(`Node ${process.version}`, '24 LTS or newer');
else if (major === 22 && minor >= 16) ok(`Node ${process.version}`, 'supported (24 LTS recommended)');
else warn(`Node ${process.version}`, 'older than HQ targets - install Node 24 LTS from nodejs.org');

let db = null;
try {
  const { DatabaseSync } = await import('node:sqlite');
  db = new DatabaseSync(':memory:');
  const v = db.prepare('SELECT sqlite_version() v').get().v;
  ok('node:sqlite works', `SQLite ${v}`);
} catch (e) {
  bad('node:sqlite is unavailable', e.message);
  console.log(dim('        HQ stores everything in SQLite through Node itself.'));
  console.log(dim('        Install Node 24 LTS from https://nodejs.org and re-run.'));
}

if (db) {
  const { fts5Available } = await import('../backend/lib/sqlite-caps.js');
  // The probe is what HQ itself calls; ask it about a REAL connection so the
  // answer here is the answer the app will get.
  if (fts5Available(db)) {
    ok('FTS5 full-text search', 'vault keyword search runs ranked');
  } else {
    warn('FTS5 is missing from this Node', 'vault search falls back to substring matching');
    console.log(dim(
      '        Everything else in HQ is unaffected.' +
      // Don't tell someone already on 24 to install 24 — that combination only
      // happens under HQ_NO_FTS5=1, which is the test hook, not a real machine.
      (major >= 24 ? '' : ' Node 24 LTS restores it.')
    ));
  }
  try {
    db.exec('PRAGMA journal_mode = WAL');
    ok('WAL journal mode');
  } catch (e) {
    warn('WAL unavailable', e.message);
  }
  db.close();
}

const gb = Math.round((totalmem() / 1024 ** 3) * 10) / 10;
item('Memory', `${gb} GB${gb < 8 ? dim('  (a local AI model will be slow here)') : ''}`);
item('Platform', `${process.platform} ${process.arch}`);

// ------------------------------------------------------------------- disk --

head('Disk - what HQ installed, and where');

// Bounded walker: node_modules is ~40k files and this runs on laptops and
// network-synced folders. Past the deadline it reports what it has and says so.
function dirSize(dir, deadline = Date.now() + 4000) {
  if (!existsSync(dir)) return null;
  let bytes = 0;
  let truncated = false;
  const stack = [dir];
  while (stack.length) {
    if (Date.now() > deadline) { truncated = true; break; }
    const d = stack.pop();
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { bytes += statSync(p).size; } catch { /* vanished */ } }
    }
  }
  return { bytes, truncated };
}

const mb = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
const sizeOf = (dir) => {
  const r = dirSize(dir);
  if (!r) return dim('not present');
  return `${mb(r.bytes)}${r.truncated ? dim(' (at least)') : ''}`;
};

item('HQ folder', ROOT);
item('node_modules', sizeOf(path.join(ROOT, 'node_modules')));
item('.next (build)', sizeOf(path.join(ROOT, '.next')));
item('Private Node', existsSync(path.join(ROOT, '.node')) ? sizeOf(path.join(ROOT, '.node')) : dim('not used (system Node)'));

const dbPath = path.resolve(ROOT, process.env.HQ_DB || 'data/hq.db');
if (existsSync(dbPath)) item('Your data', `${dbPath}  ${dim(mb(statSync(dbPath).size))}`);
else item('Your data', dim(`${dbPath} (created on first run)`));

const voiceModels = path.join(ROOT, 'data', 'os', 'models');
item('Voice models', existsSync(voiceModels) ? sizeOf(voiceModels) : dim('not downloaded'));

// Ollama is the only thing HQ installs OUTSIDE its own folder, so it gets
// named explicitly - it is the answer to "why is my disk full".
const ollamaModels = path.join(homedir(), '.ollama');
item('Ollama models', existsSync(ollamaModels) ? `${ollamaModels}  ${sizeOf(ollamaModels)}` : dim('none'));

const macApp = path.join(homedir(), 'Applications', 'HQ.app');
const linuxDesktop = path.join(homedir(), '.local', 'share', 'applications', 'hq.desktop');
if (existsSync(macApp)) item('Launcher', macApp);
else if (existsSync(linuxDesktop)) item('Launcher', linuxDesktop);

console.log(dim('\n    Nothing else on this machine is touched. `./uninstall.sh` (or'));
console.log(dim('    uninstall.ps1 on Windows) lists and removes exactly the above.'));

// --------------------------------------------------------------------- AI --

head('AI');

const tomlPath = process.env.HQ_OS_CONFIG || path.join(ROOT, 'config', 'os.toml');
const toml = existsSync(tomlPath) ? readFileSync(tomlPath, 'utf8') : '';
if (!toml) item('Config', dim('config/os.toml not created yet (defaults apply)'));

// Deliberately not smol-toml: the doctor must work before `npm install`.
const block = (name) => {
  const m = new RegExp(`(^|\\n)\\[${name.replace(/\./g, '\\.')}\\]\\r?\\n([\\s\\S]*?)(?=\\n\\[|$)`).exec(toml);
  return m ? m[2] : '';
};
const scalar = (name, key) => {
  const m = new RegExp(`^\\s*${key}\\s*=\\s*"?([^"#\\s]*)"?`, 'm').exec(block(name));
  return m ? m[1] : '';
};

const aiOff = scalar('agent', 'enabled') === 'false';
if (aiOff) {
  item('Mode', `${bold('lite')} - no AI at all`);
  console.log(dim('\n    Nothing reaches a model, and no AI packages are needed.'));
  console.log(dim('    Add a brain any time:  npm run os:setup'));
} else {
  const provider = scalar('llm.fallback', 'provider') || 'ollama';
  const model = scalar('llm.fallback', 'model');
  item('Mode', `${bold('full')} - AI on`);
  item('Provider', `${provider}${model ? dim('  ' + model) : ''}`);

  // Claude: a Claude Code login OR a key, plus the SDK that uses them.
  const claudeLogin = existsSync(path.join(homedir(), '.claude', '.credentials.json'));
  const envFile = existsSync(path.join(ROOT, '.env')) ? readFileSync(path.join(ROOT, '.env'), 'utf8') : '';
  const claudeKey = Boolean(process.env.ANTHROPIC_API_KEY) || /^\s*ANTHROPIC_API_KEY\s*=\s*\S/m.test(envFile);
  const sdk = existsSync(path.join(ROOT, 'node_modules', '@anthropic-ai', 'claude-agent-sdk'));
  if (claudeLogin || claudeKey) {
    if (sdk) ok('Claude', claudeLogin ? 'Claude Code login' : 'API key');
    else warn('Claude credentials found, package missing', 'run: npm run os:ai');
  } else {
    item('Claude', dim('not configured'));
  }

  if (provider === 'ollama') {
    const url = (scalar('llm.fallback', 'base_url') || 'http://127.0.0.1:11434/v1').replace(/\/v1$/, '');
    const reach = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(1500) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!reach) {
      const installed = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ollama'], { encoding: 'utf8' }).status === 0;
      if (installed) warn('Ollama is installed but not answering', `start it, then reload HQ  (${url})`);
      else bad('Ollama is not installed', 'run: npm run os:setup  (or switch to Claude)');
    } else {
      const names = (reach.models || []).map((m) => m.name);
      if (model && !names.some((n) => n === model || n.startsWith(model.split(':')[0]))) {
        warn('Ollama is running but lacks the configured model', `${model} - run: npm run os:model`);
      } else {
        ok('Ollama is running', names.length ? names.slice(0, 3).join(', ') : 'no models pulled');
      }
    }
  }
}

// ------------------------------------------------------------------ verdict --

console.log('');
if (problems) {
  console.log(`  ${red(`${problems} thing${problems > 1 ? 's' : ''} need attention`)} - see the XX lines above.\n`);
  process.exit(1);
}
console.log(`  ${green('HQ can run on this machine.')}\n`);
