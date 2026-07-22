// The Forge — Jarvis's self-update engine. When the user asks Jarvis to change
// how HQ itself works ("make study mode pomodoro", "add a widget"), the
// update_self tool lands here: a background job that lets a dedicated agent
// (the Forge) edit THIS repository, then proves the change (npm test builds
// and runs the suite), commits it, and restarts the app. The user never has to
// open Claude Code.
//
// Safety model (each layer independent):
//   - config gate: [agent.forge] enabled, default OFF.
//   - one confirmation card/spoken yes before anything starts (update_self is
//     a 'system' tool, so the kernel's taint wall also applies — a session
//     that touched the web can never trigger a self-update).
//   - forgeGate() confines every tool call: file edits only inside the repo
//     (never .env, data/, .git/), bash only from a fixed allowlist with no
//     shell operators.
//   - git checkpoint commit before the run captures the EXACT working tree
//     (untracked included); any failure rolls back to it verbatim.
//   - the update only applies if `npm test` is green (pretest builds, so this
//     proves the build AND the suite); only then does the app restart.
import { execFileSync, execSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOsConfig } from '../config.js';
import { emit } from '../events.js';
import { broadcast } from '../ws.js';
import { announce } from '../protocols.js';
import { addNotification } from '../../lib/notify.js';
import { singleton } from '../../runtime.js';

const HQ_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Shared across both module graphs so a run started from voice (server graph)
// is visible to /api routes (Next graph) and vice versa.
const state = singleton('os.forge', () => ({
  running: false, startedAt: 0, instruction: null, last: null,
}));

export function forgeStatus() {
  return {
    running: state.running,
    started_at: state.running ? state.startedAt : null,
    instruction: state.running ? state.instruction : null,
    last: state.last,
  };
}

// ---- the permission gate (pure, unit-tested) --------------------------------

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep']);
const WRITE_TOOLS = new Set(['Write', 'Edit']);
const FREE_TOOLS = new Set(['BashOutput', 'KillShell', 'TodoWrite']);
const BASH_ALLOW = [
  /^npm test(\s|$)/,
  /^npm run build(\s|$)/,
  /^git (status|diff|log|add|commit|rev-parse|show|ls-files)(\s|$)/,
];

/**
 * Decide one Forge tool call. Files are confined to the repo (never .env,
 * data/, .git/, node_modules writes); bash is a fixed allowlist with shell
 * operators rejected outright (so `git commit -m x && anything` can't ride an
 * allowed prefix). Returns { allow, reason? }.
 */
export function forgeGate(name, input, { root = HQ_ROOT } = {}) {
  if (name === 'Bash') {
    const cmd = String(input?.command || '').trim();
    if (/[;&|<>`$\n\r]/.test(cmd)) {
      return { allow: false, reason: 'Shell operators are not allowed — one plain command per call.' };
    }
    if (BASH_ALLOW.some((re) => re.test(cmd))) return { allow: true };
    return {
      allow: false,
      reason:
        `Not on the Forge allowlist: "${cmd.slice(0, 80)}". ` +
        'Allowed: npm test, npm run build, git status/diff/log/add/commit/rev-parse/show/ls-files.',
    };
  }
  if (FILE_TOOLS.has(name)) {
    const p = input?.file_path || input?.path || '';
    if (!p) return { allow: true }; // Glob/Grep with no path default to the repo cwd
    const rel = path.relative(path.resolve(root), path.resolve(root, String(p)));
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { allow: false, reason: `Path escapes the HQ repo: ${p}` };
    }
    const norm = rel.replace(/\\/g, '/');
    if (/^\.env($|\.|\/)/.test(norm) || norm.startsWith('data/') || norm === 'data'
        || norm.startsWith('.git/') || norm === '.git') {
      return { allow: false, reason: `Off-limits to the Forge: ${norm} (.env, data/ and .git/ are protected).` };
    }
    if (WRITE_TOOLS.has(name) && (norm.startsWith('node_modules/') || norm === 'node_modules')) {
      return { allow: false, reason: 'The Forge does not edit node_modules.' };
    }
    return { allow: true };
  }
  if (FREE_TOOLS.has(name)) return { allow: true };
  return { allow: false, reason: `${name} is not available to the Forge.` };
}

// ---- git / shell helpers ----------------------------------------------------

function git(args) {
  return execFileSync('git', args, { cwd: HQ_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

// ---- the job ----------------------------------------------------------------

/**
 * Start a self-update. Validates gates, then runs the whole pipeline in the
 * background and returns immediately so the conversation can continue; the
 * result is announced (voice), notified (bell), emitted (os_events), and
 * broadcast (WS). Deps are injectable for tests.
 */
export function startForge({ instruction, sessionId } = {}, deps = {}) {
  const cfg = getOsConfig();
  if (cfg.agent.forge?.enabled !== true) {
    return { error: 'Self-update is disabled. Turn on [agent.forge] enabled = true in config/os.toml first.' };
  }
  const task = String(instruction || '').trim();
  if (task.length < 8) {
    return { error: 'Describe the change precisely — what to build or modify, and the expected behavior.' };
  }
  if (state.running) {
    return { error: `An update is already running (started ${new Date(state.startedAt).toLocaleTimeString()}): "${state.instruction}". Wait for it to finish.` };
  }
  try {
    (deps.git || git)(['rev-parse', 'HEAD']);
  } catch {
    return { error: 'The HQ folder is not a git repository — self-update needs git for checkpoint and rollback.' };
  }

  state.running = true;
  state.startedAt = Date.now();
  state.instruction = task;
  emit({ source: 'agent', kind: 'forge.started', actor: 'agent', sessionId, payload: { instruction: task } });
  broadcast({ type: 'forge.state', running: true, instruction: task });
  runJob({ instruction: task, sessionId }, deps).catch((e) => {
    // runJob handles its own failures; this catch is a last-resort latch release.
    state.running = false;
    console.error('[os/forge] job crashed outside its own handler:', e);
  });

  return {
    ok: true,
    status: 'started',
    note:
      'Self-update underway in the background: edit -> npm test (build + suite) -> git commit -> restart. ' +
      'Tell the user it is in progress and that you will announce the result in a few minutes. ' +
      'If it succeeds HQ restarts itself; a failure rolls everything back untouched.',
  };
}

async function runJob({ instruction, sessionId }, deps = {}) {
  const g = deps.git || git;
  const runShell = deps.runShell || ((cmd, timeout) =>
    execSync(cmd, { cwd: HQ_ROOT, encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  const started = Date.now();
  let checkpoint = null;

  const finish = (kind, payload, line) => {
    state.running = false;
    state.last = { kind, at: Date.now(), instruction, ...payload };
    emit({ source: 'agent', kind, actor: 'agent', sessionId, payload: { instruction, seconds: Math.round((Date.now() - started) / 1000), ...payload } });
    broadcast({ type: 'forge.state', running: false, result: kind, instruction, ...payload });
    try {
      addNotification({
        kind: 'jarvis',
        title: kind === 'forge.succeeded' ? 'Jarvis updated himself' : 'Jarvis self-update failed',
        body: line,
      });
    } catch { /* notification must never mask the result */ }
    try { announce(line); } catch { /* voice may be off */ }
  };

  try {
    // 1. Checkpoint: commit the entire current tree so rollback is exact.
    g(['add', '-A']);
    if (g(['status', '--porcelain']).trim()) {
      g(['commit', '-m', 'jarvis-forge: checkpoint before self-update', '--no-verify']);
    }
    checkpoint = g(['rev-parse', 'HEAD']).trim();

    // 2. The Forge agent edits the code (every tool call passes forgeGate).
    const { runForgeTurn } = await import('../llm/client.js');
    const summary = await (deps.runForgeTurn || runForgeTurn)({
      prompt: instruction,
      sessionTag: sessionId,
      canUseTool: (name, input) => {
        const v = forgeGate(name, input);
        return Promise.resolve(
          v.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: v.reason }
        );
      },
    });

    // 3. Prove it: pretest builds, then the whole suite runs. Never trust the
    //    model's own claim that things are green.
    runShell('npm test', 15 * 60 * 1000);

    // 4. Apply: commit the change.
    g(['add', '-A']);
    if (!g(['status', '--porcelain']).trim()) {
      finish(
        'forge.failed',
        { reason: 'no_changes', summary: String(summary || '').slice(0, 2000) },
        'The update run finished without changing any code, sir — nothing was applied.'
      );
      return;
    }
    g(['commit', '-m', `jarvis-forge: ${instruction.slice(0, 120)}`, '--no-verify']);
    const commit = g(['rev-parse', 'HEAD']).trim();

    finish(
      'forge.succeeded',
      { commit, checkpoint, summary: String(summary || '').slice(0, 2000) },
      'Update complete, sir — tests and build are green, the change is committed. Restarting myself now.'
    );
    (deps.restartApp || restartApp)();
  } catch (e) {
    try {
      if (checkpoint) {
        g(['reset', '--hard', checkpoint]);
        g(['clean', '-fd']); // remove files the run created; ignored files (node_modules, data) untouched
      }
    } catch (re) {
      console.error('[os/forge] ROLLBACK FAILED:', re.message);
    }
    finish(
      'forge.failed',
      { reason: String(e.message || e).slice(0, 500), checkpoint },
      'The self-update failed, sir — I rolled everything back; nothing changed. The error is in my events log.'
    );
  }
}

// Relaunch via the existing auto-restart script (build-first, no-downtime,
// targeted, locked). It requires the dirty marker, so drop one.
function restartApp() {
  try {
    writeFileSync(path.join(HQ_ROOT, 'data', '.autorestart-dirty'), String(Date.now()));
  } catch { /* marker dir may be missing in tests */ }
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HQ_ROOT, 'scripts', 'restart-app.ps1')],
    { cwd: HQ_ROOT, detached: true, stdio: 'ignore' }
  );
  child.unref();
}

// Test seam: reset the running latch.
export function _resetForgeForTest() {
  state.running = false;
  state.startedAt = 0;
  state.instruction = null;
}
