// HQ/OS Protocols — voice-activated modes, said as "Activate <name> Protocol".
//
//   Deadman    — voice-ONLY self-destruct: erases the user's HQ data. Armed by
//                voice, confirmed by a spoken passphrase, gated OFF in config by
//                default. There is deliberately no API/agent/UI trigger.
//   Content    — display-time data mask (see content-mask.js): the UI shows fake
//                data so screenshots/streams never leak the real thing.
//   All Ears   — the mic stays continuously open; no wake word, no name, no
//                click between turns, until you deactivate it.
//   Study Mode — a Pomodoro cycle (default 25-min focus / 5-min break, with a
//                15-min long break after the 4th round) with spoken phase
//                announcements; pomodoro = false restores the single countdown.
//
// This module owns protocol STATE + LOGIC + the phrase matcher. The voice
// orchestrator (voice/index.js) owns the mic-loop flow and calls in here; the
// /api/os/protocols route toggles the three safe protocols (never Deadman).
//
// Dependency-light on purpose (config + events + ws only) so nothing the agent
// can reach ever imports a path to Deadman. The voice layer registers a speaker
// hook so timed announcements (study's end) can be spoken when voice is live.
import { rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOsConfig } from './config.js';
import { emit } from './events.js';
import { broadcast } from './ws.js';
import { singleton } from '../runtime.js';

// hq root = two levels up from backend/os/ (mirrors config.js/db.js).
export const HQ_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---- runtime state ----------------------------------------------------------

// Shared across both module graphs (see backend/runtime.js). This one is
// security-relevant: voice arms Content Protocol through server.js's copy of
// this module, while the API response mask reads contentActive() from Next's
// bundled copy. If the two forked, saying "activate content protocol" would
// flip a flag nobody reads and real names/amounts would keep streaming to a
// screen share that the user believes is masked.
const runtimeState = singleton('os.protocols', () => ({
  content: false,
  allEars: false,
  build: false,
  // phase: 'focus' | 'break' | 'long_break' (null when inactive). `minutes` is
  // the CURRENT phase's length; `cycle` counts focus rounds within the set.
  // While paused the timer is cleared and `pausedLeft` holds the frozen
  // remaining ms; `endsAt` is stale until resume recomputes it.
  study: { active: false, phase: null, cycle: 0, endsAt: 0, minutes: 25, timer: null, paused: false, pausedLeft: 0 },
  speaker: null, // { say, sayEnd } registered by the voice layer
}));
const state = runtimeState;

export function registerSpeaker(hook) { runtimeState.speaker = hook; }
// Exported so other subsystems (e.g. the Forge's completion report) can speak
// in Jarvis's voice; a no-op when voice is off.
export function announce(text) {
  if (runtimeState.speaker) { runtimeState.speaker.say(text); runtimeState.speaker.sayEnd(); }
}

export const contentActive = () => state.content;
export const allEarsActive = () => state.allEars;
// Build Mode: the kernel reads this each turn to pick the heavier build_model
// (Opus) instead of the fast default (Sonnet).
export const buildActive = () => state.build === true;

export function studyStatus() {
  const cfg = studyCfg();
  const remaining = !state.study.active ? 0
    : state.study.paused ? state.study.pausedLeft
    : Math.max(0, state.study.endsAt - Date.now());
  return {
    active: state.study.active,
    paused: state.study.active && state.study.paused,
    pomodoro: cfg.pomodoro,
    phase: state.study.active ? state.study.phase : null,
    cycle: state.study.active ? state.study.cycle : null,
    cycles: cfg.pomodoro ? cfg.cycles : null,
    // The full session plan, so the UI can draw the milestone track.
    focus_minutes: cfg.focus,
    break_minutes: cfg.brk,
    long_break_minutes: cfg.longBrk,
    ends_at: state.study.active ? state.study.endsAt : null,
    // Inactive: the length the NEXT session would start with (for UI labels).
    minutes: state.study.active ? state.study.minutes : (cfg.pomodoro ? cfg.focus : cfg.minutes),
    remaining_ms: remaining,
  };
}

export function deadmanAvailable() {
  return getOsConfig().protocols?.deadman?.enabled === true;
}

/** The full protocol picture, for the GET route and the UI. */
export function protocolsView() {
  return {
    content: { active: state.content },
    all_ears: { active: state.allEars },
    build: { active: state.build === true },
    study: studyStatus(),
    deadman: { available: deadmanAvailable(), voice_only: true },
  };
}

function broadcastState() {
  broadcast({ type: 'protocol.state', protocols: protocolsView() });
}

// ---- the three safe protocols (voice OR the /protocols route) ---------------

// Canonical metadata + spoken confirmations. Deadman is intentionally absent —
// it is never a plain toggle.
export const SAFE_PROTOCOLS = {
  build: {
    label: 'Build Mode Protocol',
    on: 'Build mode engaged, sir — switching to full power for the heavy lifting.',
    off: 'Build mode disengaged. Back to quick and conversational.',
  },
  content: {
    label: 'Content Protocol',
    on: 'Content protocol engaged. Your data is masked for the screen now, sir.',
    off: 'Content protocol disengaged. Real data restored.',
  },
  all_ears: {
    label: 'All Ears Protocol',
    on: 'All ears, sir. I am listening continuously — no need to say my name.',
    off: 'All ears disengaged. Say my name when you need me.',
  },
  study: {
    label: 'Study Mode Protocol',
    on: null, // spoken with the minute count in setProtocol
    off: 'Study mode cancelled.',
  },
};

// Normalized [protocols.study] config with defaults (pomodoro is the default).
function studyCfg() {
  const c = getOsConfig().protocols?.study || {};
  const num = (v, d) => Math.max(1, Number(v) || d);
  return {
    pomodoro: c.pomodoro !== false,
    focus: num(c.focus_minutes, 25),
    brk: num(c.break_minutes, 5),
    longBrk: num(c.long_break_minutes, 15),
    cycles: num(c.cycles, 4),
    minutes: num(c.minutes, 60), // legacy single-countdown length
  };
}

/**
 * Pomodoro transition (pure, unit-tested): given the phase that just ENDED and
 * the normalized config, return the next phase or { done: true } once the long
 * break closes the set.
 */
export function nextStudyPhase({ phase, cycle }, cfg) {
  if (phase === 'focus') {
    return cycle >= cfg.cycles
      ? { phase: 'long_break', cycle, minutes: cfg.longBrk }
      : { phase: 'break', cycle, minutes: cfg.brk };
  }
  if (phase === 'break') return { phase: 'focus', cycle: cycle + 1, minutes: cfg.focus };
  return { done: true };
}

function startPhase(phase, cycle, minutes) {
  clearTimeout(state.study.timer);
  state.study = { active: true, phase, cycle, minutes, endsAt: Date.now() + minutes * 60000, timer: null, paused: false, pausedLeft: 0 };
  state.study.timer = setTimeout(onStudyPhaseEnd, minutes * 60000);
}
function startStudy() {
  const cfg = studyCfg();
  startPhase('focus', 1, cfg.pomodoro ? cfg.focus : cfg.minutes);
}
function stopStudy() {
  clearTimeout(state.study.timer);
  state.study = { active: false, phase: null, cycle: 0, endsAt: 0, minutes: state.study.minutes, timer: null, paused: false, pausedLeft: 0 };
}

/**
 * Pause / resume the running study countdown. Pausing clears the phase timer
 * and freezes the remaining time; resuming recomputes endsAt and re-arms it.
 * The phase/cycle position in the Pomodoro set is untouched either way.
 * Returns { view, spoken } like setProtocol. Throws when no session is active.
 */
export function setStudyPaused(paused, { actor = 'user' } = {}) {
  if (!state.study.active) throw new Error('Study Mode is not active, sir.');
  const on = paused === true;
  let spoken;
  if (on === state.study.paused) {
    spoken = on ? 'Study Mode is already paused, sir.' : 'Study Mode is already running, sir.';
    return { view: protocolsView(), spoken };
  }
  if (on) {
    clearTimeout(state.study.timer);
    state.study.timer = null;
    state.study.pausedLeft = Math.max(0, state.study.endsAt - Date.now());
    state.study.paused = true;
    spoken = 'Study Mode paused, sir. The clock holds until you resume.';
  } else {
    state.study.endsAt = Date.now() + state.study.pausedLeft;
    state.study.timer = setTimeout(onStudyPhaseEnd, state.study.pausedLeft);
    state.study.paused = false;
    const left = Math.max(1, Math.ceil(state.study.pausedLeft / 60000));
    state.study.pausedLeft = 0;
    spoken = `Resuming, sir — ${left} ${left === 1 ? 'minute' : 'minutes'} left in this block.`;
  }
  emit({
    source: 'protocol', kind: 'protocol.study_paused', actor,
    payload: { paused: on, phase: state.study.phase, cycle: state.study.cycle },
  });
  broadcastState();
  return { view: protocolsView(), spoken };
}

/**
 * Skip the rest of the current phase — semantically "this phase ends NOW", so
 * it rides the normal transition path (onStudyPhaseEnd): next phase starts,
 * the chime broadcast fires, and the transition line is spoken via announce().
 * Skipping the long break (or the legacy single countdown) ends the session.
 * A paused clock skips straight into the next phase RUNNING. Throws when no
 * session is active. Returns { view } — the transition announces itself, so
 * there is deliberately no extra `spoken` line (voice would say it twice).
 */
export function skipStudyPhase({ actor = 'user' } = {}) {
  if (!state.study.active) throw new Error('Study Mode is not active, sir.');
  clearTimeout(state.study.timer);
  state.study.timer = null;
  state.study.paused = false;
  state.study.pausedLeft = 0;
  emit({
    source: 'protocol', kind: 'protocol.study_skipped', actor,
    payload: { phase: state.study.phase, cycle: state.study.cycle },
  });
  onStudyPhaseEnd();
  return { view: protocolsView() };
}
function finishStudy(line) {
  stopStudy();
  emit({ source: 'protocol', kind: 'protocol.study_ended', actor: 'system' });
  broadcast({ type: 'protocol.study_ended' });
  broadcastState();
  announce(line);
}
function onStudyPhaseEnd() {
  const cfg = studyCfg();
  if (!cfg.pomodoro) {
    finishStudy('Session complete, sir.');
    return;
  }
  const next = nextStudyPhase(state.study, cfg);
  if (next.done) {
    finishStudy('Session complete, sir.');
    return;
  }
  startPhase(next.phase, next.cycle, next.minutes);
  emit({
    source: 'protocol', kind: 'protocol.study_phase', actor: 'system',
    payload: { phase: next.phase, cycle: next.cycle, minutes: next.minutes },
  });
  // Dedicated transition message so the UI can chime exactly once per phase
  // change — the steady protocol.state broadcast also fires on (re)connects.
  broadcast({ type: 'protocol.study_phase', phase: next.phase, cycle: next.cycle, minutes: next.minutes });
  broadcastState();
  // Terse, direct transition lines — no preamble, rationale, or Pomodoro
  // explainer. Just the state change and its length.
  announce(
    next.phase === 'break'
      ? `Break time, ${next.minutes} minutes.`
      : next.phase === 'long_break'
        ? `Long break, ${next.minutes} minutes.`
        : `Back to work, ${next.minutes}-minute block.`
  );
}

/**
 * Toggle one of the three safe protocols. Refuses Deadman (voice-only). Returns
 * { view, spoken } — `spoken` is the line the voice layer should say (the route
 * ignores it). Emits an audit event and broadcasts the new state.
 */
export function setProtocol(name, active, { actor = 'user' } = {}) {
  if (name === 'deadman') {
    throw new Error('The Deadman protocol is voice-only; it cannot be toggled here.');
  }
  const meta = SAFE_PROTOCOLS[name];
  if (!meta) throw new Error(`Unknown protocol '${name}'.`);
  const on = active === true;

  let spoken;
  if (name === 'content') { state.content = on; spoken = on ? meta.on : meta.off; }
  else if (name === 'all_ears') { state.allEars = on; spoken = on ? meta.on : meta.off; }
  else if (name === 'build') { state.build = on; spoken = on ? meta.on : meta.off; }
  else if (name === 'study') {
    if (on) {
      const cfg = studyCfg();
      startStudy();
      // Terse start line — state the block, not how Pomodoro works.
      spoken = cfg.pomodoro
        ? `Study mode engaged, sir. ${cfg.focus}-minute focus block starting now.`
        : `Study mode engaged. ${state.study.minutes} minutes on the clock, sir.`;
    } else {
      stopStudy();
      spoken = meta.off;
    }
  }

  emit({ source: 'protocol', kind: `protocol.${name}`, actor, payload: { active: on } });
  broadcastState();
  return { view: protocolsView(), spoken };
}

// ---- the phrase matcher (pure) ----------------------------------------------

const norm = (t) => String(t || '')
  .toLowerCase()
  .replace(/[^\w\s]/g, ' ')  // drop punctuation
  .replace(/\s+/g, ' ')
  .trim();

const ON_VERB = /^(activate|engage|enable|enter|start|begin|initiate|turn on|switch on)\b/;
const OFF_VERB = /^(deactivate|disengage|disable|exit|leave|stop|end|cancel|turn off|switch off|stand down)\b/;
// Pause/resume/skip only make sense for Study Mode; the voice handler refuses
// the other protocols. "continue" is deliberately absent from ON_VERB so these
// never collide.
const PAUSE_VERB = /^(pause|hold|suspend|freeze)\b/;
const RESUME_VERB = /^(resume|continue|unpause|un pause)\b/;
const SKIP_VERB = /^(skip|fast forward)\b/;
// "Skip the break / this focus round / ahead" never names the protocol, so a
// skip with any phase-ish word resolves to study on its own.
const SKIP_STUDY_WORDS = /\b(break|focus|phase|round|ahead)\b/;

// Protocol keyword → canonical id. Order matters only for readability; the
// keywords are mutually exclusive.
const PROTO_KEYWORDS = [
  [/\bdead ?man\b/, 'deadman'],
  [/\bcontent\b/, 'content'],
  [/\ball ?ears\b/, 'all_ears'],
  [/\bbuild\b/, 'build'],
  [/\bstudy\b/, 'study'],
];

/**
 * Recognize an "(De)Activate <name> Protocol" command. Returns
 * { action: 'activate' | 'deactivate' | 'pause' | 'resume' | 'skip',
 * protocol } or null. Requires the verb at the START of the utterance so it
 * never fires on incidental mentions ("should I activate the deadman
 * protocol?" is a question, not a command).
 */
export function matchProtocolCommand(text) {
  const t = norm(text);
  let action = null;
  if (ON_VERB.test(t)) action = 'activate';
  else if (OFF_VERB.test(t)) action = 'deactivate';
  else if (PAUSE_VERB.test(t)) action = 'pause';
  else if (RESUME_VERB.test(t)) action = 'resume';
  else if (SKIP_VERB.test(t)) action = 'skip';
  else return null;
  for (const [re, id] of PROTO_KEYWORDS) {
    if (re.test(t)) return { action, protocol: id };
  }
  if (action === 'skip' && SKIP_STUDY_WORDS.test(t)) return { action, protocol: 'study' };
  return null;
}

/**
 * The Deadman confirmation passphrase — deliberately NOT a plain "yes", and it
 * must be essentially the whole utterance, so nothing casual can confirm a wipe.
 */
export function isDeadmanConfirm(text) {
  return /^confirm dead ?man( protocol)?$/.test(norm(text));
}

// ---- Deadman: target resolution + confined purge (all pure/testable) --------

// Refuse to treat a filesystem root, drive root, or the home directory as the
// deletion root — a mis-resolved path must never nuke a whole drive or home.
function isRootish(dir) {
  const r = path.resolve(dir);
  return r === path.parse(r).root || r === path.resolve(process.env.HOME || process.env.USERPROFILE || '~');
}

/** Assert `target` is `root` itself or strictly inside it. Throws otherwise. */
export function assertConfined(target, root) {
  const r = path.resolve(root);
  const p = path.resolve(target);
  if (isRootish(r)) throw new Error(`Deadman refused: '${r}' is a drive/home root, not the HQ folder.`);
  if (p !== r && !p.startsWith(r + path.sep)) {
    throw new Error(`Deadman refused: '${p}' is outside the HQ folder '${r}'.`);
  }
  return p;
}

/**
 * The absolute paths a Deadman wipe removes, given the hq root and a scope.
 *   scope 'data' → the data/ folder, config/os.toml, and .env (all real data;
 *                  app code survives so HQ can be rebuilt).
 *   scope 'all'  → the entire hq folder (literally everything in it).
 */
export function resolveDeadmanTargets(root, scope) {
  if (scope === 'all') return [path.resolve(root)];
  return [
    path.join(root, 'data'),
    path.join(root, 'config', 'os.toml'),
    path.join(root, '.env'),
  ].map((p) => path.resolve(p));
}

/** Delete each target (recursively, tolerating absent paths), confined to root. */
export function purgeTargets(targets, { root }) {
  const removed = [];
  for (const target of targets) {
    assertConfined(target, root);
    if (!existsSync(target)) continue;
    rmSync(target, { recursive: true, force: true });
    removed.push(target);
  }
  return removed;
}

/**
 * Generate a detached self-purge script for scope 'all' — deleting the running
 * app's own code/node_modules in-process fails on Windows (loaded modules are
 * locked), so an external script waits for this process to exit, then removes
 * the tree and itself. Pure (text in, script out) so it is unit-testable.
 * Guards: it re-checks the folder still looks like HQ (has package.json) before
 * deleting, so a wrong path can't wipe an unrelated folder.
 */
export function buildPurgeScript({ root, pid, platform = process.platform }) {
  // Resolve with the TARGET platform's path rules so the script is correct
  // regardless of the host running the generator (matters for tests).
  if (platform === 'win32') {
    const r = path.win32.resolve(root);
    return {
      ext: 'cmd',
      body: [
        '@echo off',
        ':wait',
        `tasklist /FI "PID eq ${pid}" | find "${pid}" >nul && ( timeout /t 1 /nobreak >nul & goto wait )`,
        `if not exist "${r}\\package.json" exit /b 1`,
        `rmdir /s /q "${r}"`,
        'del "%~f0"',
        '',
      ].join('\r\n'),
    };
  }
  const r = path.posix.normalize(root);
  return {
    ext: 'sh',
    body: [
      '#!/bin/sh',
      `while kill -0 ${pid} 2>/dev/null; do sleep 1; done`,
      `[ -f "${r}/package.json" ] || exit 1`,
      `rm -rf "${r}"`,
      'rm -- "$0"',
      '',
    ].join('\n'),
  };
}

// ---- Deadman: the live fire path (voice-only caller) ------------------------

// Process-wide, not module-wide: this is the one-shot guard on an irreversible
// wipe, so it must hold across both module graphs even though the only caller
// today is voice (server graph). A per-graph flag could let the same fire run
// twice if a second caller is ever added.
const deadman = singleton('os.protocols.deadman', () => ({ fired: false }));

/**
 * Execute the wipe. Called ONLY from the voice orchestrator after arming +
 * spoken passphrase. Emits/broadcasts, then either deletes in-process (data
 * scope) or hands off to a detached script (all scope) and exits so file
 * handles release. `deps` is injectable for tests; real callers pass nothing.
 */
export async function fireDeadman(deps = {}) {
  if (deadman.fired) return { ok: false, reason: 'already fired' };
  deadman.fired = true;
  const cfg = getOsConfig().protocols?.deadman || {};
  const scope = deps.scope || (cfg.scope === 'all' ? 'all' : 'data');
  const root = deps.root || HQ_ROOT;

  emit({ source: 'protocol', kind: 'protocol.deadman_fired', actor: 'user', payload: { scope } });
  broadcast({ type: 'protocol.deadman_fired', scope });

  const exit = deps.exit || ((code = 0) => setTimeout(() => process.exit(code), 400));

  if (scope === 'all') {
    // Hand off to a detached external script (can't delete our own loaded code).
    const { writeFileSync, mkdtempSync } = deps.fs || await import('node:fs');
    const { spawn } = deps.child_process || await import('node:child_process');
    const os = deps.os || await import('node:os');
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'hq-deadman-'));
    const { ext, body } = buildPurgeScript({ root, pid: process.pid });
    const scriptPath = path.join(tmp, `purge.${ext}`);
    writeFileSync(scriptPath, body, ext === 'sh' ? { mode: 0o755 } : undefined);
    const child = process.platform === 'win32'
      ? spawn('cmd.exe', ['/c', scriptPath], { detached: true, stdio: 'ignore' })
      : spawn('sh', [scriptPath], { detached: true, stdio: 'ignore' });
    child.unref();
    exit(0);
    return { ok: true, scope, handoff: scriptPath };
  }

  // data scope: close the DB (release the WAL handle) then delete in-process.
  try {
    const { db } = deps.dbmod || await import('./db.js');
    db.close();
  } catch { /* already closed / test */ }
  const removed = purgeTargets(resolveDeadmanTargets(root, 'data'), { root });
  exit(0);
  return { ok: true, scope, removed };
}

// Test seam: reset the one-shot latch so a scratch-dir test can call fire twice.
export function _resetDeadmanForTest() { deadman.fired = false; }
