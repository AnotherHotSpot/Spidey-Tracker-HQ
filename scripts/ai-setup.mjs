#!/usr/bin/env node
// `npm run os:setup` — choose what runs HQ's AI, or choose to have none.
//
// This is the one question the installers ask, and it exists because the
// default answer used to be "download 5 GB of Ollama before you have seen the
// app". Four of the five answers download nothing at all:
//
//   none      lite mode. No AI, no packages, no model. HQ is complete without it.
//   claude    your existing Claude account. One npm package, no model download.
//   ollama    free and fully local. Free of an account, not free of disk.
//             If Ollama is ALREADY on the machine this costs nothing either.
//   endpoint  OpenAI / Gemini / LM Studio / anything OpenAI-compatible. A URL
//             and a key you already have.
//   later     lite for now; the same menu is one command away.
//
// Two phases, because the installers need them at different times:
//
//   ask     interactive, and dependency-free so it can run BEFORE `npm install`
//           (that is the point — the user answers up front, then walks away).
//           Writes the answer to .hq-brain.
//   apply   does the work, after dependencies exist.
//
// With no arguments it does both, which is what `npm run os:setup` wants.
//
// Non-interactive: HQ_BRAIN=none|claude|ollama|endpoint|later, or HQ_MODE=lite
// |full for the older installers. No tty and no variable = ask nothing, choose
// `later` (a provisioning script must never hang, and must never surprise
// someone with a 5 GB download).
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { createReadStream, existsSync, copyFileSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTomlScalar } from '../backend/lib/toml-scalar.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// HQ_OS_CONFIG is the app's own override (backend/os/config.js) — honouring it
// here keeps the installer and the running app writing the same file, and lets
// the tests point this at a scratch copy.
const CFG = process.env.HQ_OS_CONFIG || path.join(ROOT, 'config', 'os.toml');
const EXAMPLE = path.join(ROOT, 'config', 'os.toml.example');
const CHOICE_FILE = path.join(ROOT, '.hq-brain');
const IS_WIN = process.platform === 'win32';

// ---- looks -----------------------------------------------------------------

const NO_COLOR = process.env.NO_COLOR || !process.stdout.isTTY;
const c = (code, s) => (NO_COLOR ? s : `\x1b[${code}m${s}\x1b[0m`);
const bold = (s) => c('1', s);
const dim = (s) => c('2', s);
const cyan = (s) => c('36', s);
const green = (s) => c('32', s);
const yellow = (s) => c('33', s);
const say = (m = '') => console.log(m ? `  ${m}` : '');

// Width is fixed at 66 rather than read from the terminal: the installers'
// output has to line up in a resized window and in a scrollback screenshot.
const W = 66;
const rule = (l, r, fill = '─') => dim(l + fill.repeat(W - 2) + r);
// Colour codes have no width; measure the plain text so padding is right.
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const INNER = W - 4; // one space of margin inside each border

function row(s = '') {
  const len = plain(s).length;
  // Truncating beats a ragged right edge: a line that overflows would push the
  // border out and break the box on every following line.
  const text = len > INNER ? s.slice(0, s.length - (len - INNER) - 1) + '…' : s;
  say(dim('│') + ' ' + text + ' '.repeat(Math.max(0, INNER - Math.min(len, INNER))) + ' ' + dim('│'));
}

/** One menu entry: [1] Name · cost, then an indented explanation. */
function option(n, name, cost, blurb, note) {
  row(`${cyan(`[${n}]`)} ${bold(name)}  ${dim('·')}  ${cost}`);
  row(`    ${dim(blurb)}`);
  if (note) row(`    ${note}`);
}

// ---- what does this machine already have? ----------------------------------

function which(bin) {
  const r = spawnSync(IS_WIN ? 'where' : 'which', [bin], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim().split(/\r?\n/)[0] : null;
}

function ollamaBin() {
  const onPath = which('ollama');
  if (onPath) return onPath;
  // Same fixed locations ollama-setup.mjs knows about: a fresh winget/brew
  // install is not on PATH until a new shell opens.
  const candidates = IS_WIN
    ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')]
    : ['/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', `${homedir()}/.local/bin/ollama`];
  return candidates.find((p) => p && existsSync(p)) || null;
}

async function detect() {
  const bin = ollamaBin();
  let models = [];
  if (bin) {
    const r = spawnSync(bin, ['list'], { encoding: 'utf8', timeout: 4000 });
    if (r.status === 0) {
      models = r.stdout.split(/\r?\n/).slice(1)
        .map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    }
  }
  const envFile = existsSync(path.join(ROOT, '.env')) ? readFileSync(path.join(ROOT, '.env'), 'utf8') : '';
  return {
    ollama: bin,
    ollamaModels: models,
    claudeLogin: existsSync(path.join(homedir(), '.claude', '.credentials.json')),
    claudeKey: Boolean(process.env.ANTHROPIC_API_KEY) || /^\s*ANTHROPIC_API_KEY\s*=\s*\S/m.test(envFile),
    ram: Math.round(totalmem() / 1024 ** 3),
  };
}

// ---- asking ----------------------------------------------------------------

/**
 * A readable handle on the user's terminal.
 *
 * Under `bash -c "$(curl ...)"` this process inherits the SCRIPT as stdin, so
 * a plain read returns instantly with nothing. /dev/tty is the real terminal
 * in that pipeline. Returns null when there genuinely isn't one.
 */
function tty() {
  if (process.stdin.isTTY) return process.stdin;
  if (!IS_WIN && existsSync('/dev/tty')) {
    try { return createReadStream('/dev/tty'); } catch { /* no controlling tty */ }
  }
  return null;
}

async function ask(det) {
  // A preset answers the question, but it must still SAY so: an unattended
  // install that prints a step header and then nothing looks like a hang.
  const preset = (process.env.HQ_BRAIN || '').toLowerCase();
  if (KNOWN.includes(preset)) {
    say(dim(`HQ_BRAIN=${preset} — not asking.`));
    return { choice: preset };
  }
  // The old installers' single question, still honoured.
  if (process.env.HQ_MODE === 'lite') { say(dim('HQ_MODE=lite — no AI.')); return { choice: 'none' }; }
  if (process.env.HQ_MODE === 'full') { say(dim('HQ_MODE=full — the local model.')); return { choice: 'ollama' }; }

  const input = tty();
  if (!input) return { choice: 'later', silent: true };

  const haveOllamaModel = det.ollama && det.ollamaModels.length > 0;
  const claudeReady = det.claudeLogin || det.claudeKey;

  say();
  say(rule('┌', '┐'));
  row(bold('Which brain should HQ use?'));
  row(dim('HQ works fully without one. This is only about the assistant:'));
  row(dim('Spidey, the voice, the nightly brain, AI-assisted imports.'));
  say(rule('├', '┤'));
  option('1', 'None', green('downloads nothing'),
    'Calendar, classes, tasks, budget, habits, resume,',
    dim('internships and the map never needed a model.'));
  row('');
  option('2', 'Claude', claudeReady ? green('~250 MB, no model') : yellow('~250 MB + an account'),
    'The best answers, on the Claude account you have.',
    claudeReady
      ? green(`found ${det.claudeLogin ? 'your Claude Code login' : 'ANTHROPIC_API_KEY'}.`)
      : dim('a Claude Code login or an API key. No model to pull.'));
  row('');
  option('3', 'Ollama', haveOllamaModel ? green('already here - 0 MB') : yellow('~5 GB'),
    'Free and fully local - no account, nothing leaves here.',
    haveOllamaModel
      ? green(`found ${det.ollamaModels.length} model(s) - HQ will use one of them.`)
      : dim(`installs Ollama, then a model sized to your ${det.ram} GB of RAM.`));
  row('');
  option('4', 'Another endpoint', green('downloads nothing'),
    'OpenAI, Gemini, LM Studio, any OpenAI-compatible URL.',
    dim('You supply the address and your own key.'));
  say(rule('└', '┘'));
  say(dim('Nothing here is permanent - Settings > AI changes it any time.'));
  say();

  const rl = createInterface({ input, output: process.stdout });
  let answer = '';
  try {
    answer = (await rl.question(`  ${bold('Choice')} ${dim('[1-4, or Enter to decide later]')}: `)).trim();
  } finally {
    rl.close();
    if (input !== process.stdin) input.destroy();
  }
  say();
  return { choice: ({ 1: 'none', 2: 'claude', 3: 'ollama', 4: 'endpoint' })[answer[0]] || 'later' };
}

const KNOWN = ['none', 'claude', 'ollama', 'endpoint', 'later'];

// ---- config writes ---------------------------------------------------------

// A first install has no os.toml; start from the documented reference so the
// user keeps every comment explaining the knobs they might want next.
function loadToml() {
  if (!existsSync(CFG) && existsSync(EXAMPLE)) copyFileSync(EXAMPLE, CFG);
  try { return readFileSync(CFG, 'utf8'); } catch { return ''; }
}

/** Apply `[section] key = literal` pairs in one read-modify-write. */
function writeToml(pairs) {
  let text = loadToml();
  for (const [section, key, literal] of pairs) text = setTomlScalar(text, section, key, literal);
  writeFileSync(CFG, text, 'utf8');
}

const str = (s) => `"${s}"`;

// ---- applying --------------------------------------------------------------

function runNode(script, args = []) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT, stdio: 'inherit',
  });
  return r.status === 0;
}

function applyNone(quiet) {
  writeToml([['agent', 'enabled', 'false']]);
  if (!quiet) {
    say(`${green('Lite mode.')} No AI: nothing to download, nothing to run, nothing contacted.`);
    say(dim('Change your mind any time:  npm run os:setup'));
  }
  return true;
}

function applyClaude(det) {
  writeToml([
    ['agent', 'enabled', 'true'],
    ['llm', 'prefer', str(det.claudeKey && !det.claudeLogin ? 'api' : 'subscription')],
    // Ollama is not on this machine, so leave the local lane off rather than
    // have every turn fail over to a port with nothing behind it.
    ['llm.fallback', 'enabled', det.ollama ? 'true' : 'false'],
  ]);
  say('Installing the Claude package (one time, no model download)...');
  const ok = runNode('ai-deps.mjs', ['claude']);
  if (!ok) {
    say(yellow('The package did not install. Re-run `npm run os:ai` when you have a connection.'));
    return false;
  }
  if (det.claudeLogin) say(`${green('Ready.')} Using your Claude Code login.`);
  else if (det.claudeKey) say(`${green('Ready.')} Using ANTHROPIC_API_KEY.`);
  else {
    say(yellow('One thing left — HQ found no Claude credentials on this machine:'));
    say(dim('  •  Claude Code subscription:  run `claude` once and log in'));
    say(dim('  •  Pay as you go:  add  ANTHROPIC_API_KEY=sk-ant-...  to .env'));
    say(dim('     then set  prefer = "api"  under [llm] in config/os.toml'));
  }
  return true;
}

function applyOllama(det) {
  // Already installed WITH a model: point HQ at what is there and download
  // nothing. This is the difference between "5 GB" and "0 MB" for anyone who
  // has ever run a local model before.
  if (det.ollama && det.ollamaModels.length) {
    const model = pickExisting(det.ollamaModels);
    writeToml([
      ['agent', 'enabled', 'true'],
      ['llm.fallback', 'enabled', 'true'],
      ['llm.fallback', 'mode', str('auto')],
      ['llm.fallback', 'provider', str('ollama')],
      ['llm.fallback', 'model', str(model)],
    ]);
    say(`${green('Using the Ollama model you already have:')} ${bold(model)} ${dim('(nothing downloaded)')}`);
    say(dim('Prefer a different one? npm run os:model -- <tag>'));
    return true;
  }
  writeToml([['agent', 'enabled', 'true']]);
  return runNode('ollama-setup.mjs');
}

// Prefer a model HQ is known to drive well, then anything that is not an
// embedding-only model (those cannot answer at all).
function pickExisting(models) {
  const known = ['granite4.1', 'llama3.2', 'llama3.1', 'qwen', 'mistral', 'gemma', 'phi'];
  const usable = models.filter((m) => !/embed/i.test(m));
  for (const k of known) {
    const hit = usable.find((m) => m.toLowerCase().startsWith(k));
    if (hit) return hit;
  }
  return usable[0] || models[0];
}

const ENDPOINTS = {
  1: { provider: 'openai', label: 'OpenAI', base: '', model: 'gpt-4o-mini', key: 'OPENAI_API_KEY' },
  2: { provider: 'gemini', label: 'Google Gemini', base: '', model: 'gemini-2.5-flash', key: 'GEMINI_API_KEY' },
  3: { provider: 'custom', label: 'LM Studio (local)', base: 'http://127.0.0.1:1234/v1', model: '', key: '' },
  4: { provider: 'custom', label: 'Something else', base: '', model: '', key: '' },
};

async function applyEndpoint() {
  const input = tty();
  if (!input) {
    say(yellow('No terminal to ask on — leaving the AI off.'));
    return applyNone(true);
  }
  say(bold('Which endpoint?'));
  for (const [n, e] of Object.entries(ENDPOINTS)) say(`  ${cyan(`[${n}]`)} ${e.label}`);
  const rl = createInterface({ input, output: process.stdout });
  try {
    const pick = ENDPOINTS[(await rl.question(`\n  ${bold('Choice')} ${dim('[1-4]')}: `)).trim()[0]] || ENDPOINTS[4];
    let base = pick.base;
    let model = pick.model;
    if (pick.provider === 'custom') {
      base = base || (await rl.question(`  ${bold('Base URL')} ${dim('(OpenAI-compatible, ends in /v1)')}: `)).trim();
      model = (await rl.question(`  ${bold('Model name')}${model ? dim(` [${model}]`) : ''}: `)).trim() || model;
    }
    if (pick.provider === 'custom' && !base) {
      say(yellow('No URL given — leaving the AI off. Re-run `npm run os:setup` any time.'));
      return applyNone(true);
    }
    const pairs = [
      ['agent', 'enabled', 'true'],
      ['llm.fallback', 'enabled', 'true'],
      ['llm.fallback', 'mode', str('force')], // an endpoint the user chose on purpose wins
      ['llm.fallback', 'provider', str(pick.provider)],
    ];
    if (model) pairs.push(['llm.fallback', 'model', str(model)]);
    if (base) pairs.push(['llm.fallback', 'base_url', str(base)]);
    if (pick.key) pairs.push(['llm.fallback', 'api_key_env', str(pick.key)]);
    writeToml(pairs);
    say('');
    say(`${green('Configured:')} ${bold(pick.label)}${model ? dim(` · ${model}`) : ''}`);
    if (pick.key) {
      // Printed, never prompted: a key typed at a prompt lands in scrollback
      // and shell history. .env is gitignored and is where HQ reads it from.
      say(`Add your key to ${bold('.env')} in this folder:`);
      say(dim(`    ${pick.key}=your-key-here`));
    }
    return true;
  } finally {
    rl.close();
    if (input !== process.stdin) input.destroy();
  }
}

/**
 * "Decide later" means two different things, so it is told which one it is.
 *
 * DURING AN INSTALL it has to write lite mode. `[agent] enabled` defaults to
 * true pointed at a local Ollama, so leaving a fresh config alone would hand
 * someone an assistant that errors on every question against a port with
 * nothing behind it — the opposite of "no AI for now".
 *
 * FROM `npm run os:setup` it must write NOTHING. Someone opening the menu on a
 * working install and pressing Enter to back out has not asked to have their
 * AI turned off, and silently doing it would be a nasty surprise.
 */
function applyLater(duringInstall) {
  if (!duringInstall) {
    say(`${dim('Nothing changed.')} Run ${bold('npm run os:setup')} again any time.`);
    return true;
  }
  writeToml([['agent', 'enabled', 'false']]);
  say(`${green('No AI for now')} — HQ opens with everything else working.`);
  say(`Run ${bold('npm run os:setup')} in this folder whenever you want to add one.`);
  return true;
}

async function apply(choice, det, duringInstall) {
  switch (choice) {
    case 'none': return applyNone(false);
    case 'claude': return applyClaude(det);
    case 'ollama': return applyOllama(det);
    case 'endpoint': return applyEndpoint();
    default: return applyLater(duringInstall);
  }
}

// ---- entry -----------------------------------------------------------------

const mode = (process.argv[2] || 'both').toLowerCase();
const det = await detect();

if (mode === 'ask') {
  const { choice, silent } = await ask(det);
  writeFileSync(CHOICE_FILE, JSON.stringify({ choice, at: new Date().toISOString() }), 'utf8');
  if (!silent && choice === 'later') say(dim('No AI for now. `npm run os:setup` opens this menu again.'));
  process.exit(0);
}

if (mode === 'apply') {
  let choice = process.env.HQ_BRAIN || '';
  if (!KNOWN.includes(choice)) {
    try { choice = JSON.parse(readFileSync(CHOICE_FILE, 'utf8')).choice; } catch { choice = 'later'; }
  }
  // One-shot: the answer belongs to this install, not to the next one.
  try { unlinkSync(CHOICE_FILE); } catch { /* never written */ }
  process.exit((await apply(choice, det, true)) ? 0 : 1);
}

const { choice } = await ask(det);
process.exit((await apply(choice, det, false)) ? 0 : 1);
