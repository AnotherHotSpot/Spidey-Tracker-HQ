// The latency tracer: an auditable, millisecond-resolution history of what a
// voice turn actually did and how long each piece took.
//
// WHY: "Spidey feels slow" is unactionable. A voice turn crosses four threads
// and two processes — mic → VAD endpointing → STT (worker thread) → the kernel
// → the Agent SDK's CLI child (model round trips + thinking) → HQ tools →
// sentence splitter → Kokoro TTS (worker thread) → the browser's audio clock.
// Any one of them can own the wait, and none of them could be seen from the
// outside. This records every leg of that journey as a span on one timeline
// with a shared clock, so the slow leg is simply the longest bar.
//
// THE CLOCK: Date.now(), deliberately, not performance.now(). Spans are raised
// on the main thread AND inside the voice worker thread, and epoch millis are
// the only clock those two share. Millisecond granularity is exactly the
// resolution the question needs (nothing here is a sub-millisecond concern).
//
// t0 is the START OF SPEECH, not the moment the transcript landed — otherwise
// the ~600ms the VAD spends waiting out trailing silence (voice.vad_silence_ms)
// would be invisible, and it is often the single biggest lever in the pipeline.
//
// OUTPUT: data/trace/voice-latency.json, rewritten (debounced, atomically) on
// every span so an editor or `Get-Content -Wait` shows the turn assembling
// live, including spans that are still open. Finished turns also append to
// voice-latency.jsonl, which is the long-run history the JSON's ring buffer
// deliberately does not keep.
//
// Every entry point is failure-tolerant by design: instrumentation must never
// be able to break a turn, so nothing here throws into a caller.
import { mkdirSync, writeFileSync, renameSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { singleton } from '../runtime.js';
import { getOsConfig } from './config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function traceCfg() {
  try { return getOsConfig().trace || {}; } catch { return {}; }
}

export function traceEnabled() {
  return traceCfg().enabled !== false;
}

// Traces live next to the database they describe. Tests point HQ_DB at a scratch
// file, so their traces follow it into the temp dir instead of polluting the
// user's real data/trace/ — no test-only branch needed here.
export function traceDir() {
  if (process.env.HQ_TRACE_DIR) return path.resolve(process.env.HQ_TRACE_DIR);
  const dbPath = path.resolve(root, process.env.HQ_DB || 'data/hq.db');
  return path.join(path.dirname(dbPath), 'trace');
}

export const traceFile = () => path.join(traceDir(), 'voice-latency.json');
const jsonlFile = () => path.join(traceDir(), 'voice-latency.jsonl');

// Shared across both module graphs (see backend/runtime.js): the voice
// orchestrator raises spans from server.js's copy while an API route reads the
// snapshot from Next's copy. A per-graph buffer would show the reader an empty
// history.
const state = singleton('os.trace', () => ({
  seq: 0,
  live: new Map(),   // id -> Trace still running
  done: [],          // finished turns, newest first
  timer: null,
}));

// A span's group is the part before ':' or '.', so `tool:query_schedule`,
// `model.turn`, and `think` roll up as tool / model / think in the summary.
const groupOf = (name) => String(name).split(/[.:]/)[0];

class Trace {
  constructor({ source = 'voice', sessionId = null, utterance = null, label = null, t0 } = {}) {
    state.seq += 1;
    this.id = `T${String(state.seq).padStart(4, '0')}`;
    this.t0 = Number.isFinite(t0) ? t0 : Date.now();
    this.source = source;
    this.session_id = sessionId;
    this.utterance = utterance;
    this.label = label;
    this.started_at = new Date(this.t0).toISOString();
    this.status = 'running';
    this.events = [];
    this.notes = {};
    state.live.set(this.id, this);
    // A turn that never reaches a terminal state (a crashed worker, a client
    // that vanished mid-playback) must not sit in `live` forever hiding the
    // next turn's numbers behind it.
    const capMs = traceCfg().max_turn_ms ?? 180000;
    this._timer = setTimeout(() => this.finish({ status: 'timeout' }), capMs);
    this._timer.unref?.();
    schedule();
  }

  /** Millis since the start of speech (this trace's zero). */
  at() { return Date.now() - this.t0; }

  /** A point in time: "the transcript landed", "the first token arrived". */
  mark(name, detail) {
    if (this.status !== 'running') return this;
    this.events.push({ kind: 'mark', name, at_ms: this.at(), ...(detail ? { detail } : {}) });
    schedule();
    return this;
  }

  /**
   * Open a span and return a handle to close it. The span is pushed
   * IMMEDIATELY with dur_ms null, so a turn watched live shows what is
   * currently running (`"dur_ms": null` = still in flight) rather than
   * appearing only once it has already finished.
   */
  begin(name, detail) {
    if (this.status !== 'running') return { end() {}, detail() {} };
    const ev = { kind: 'span', name, at_ms: this.at(), dur_ms: null, ...(detail ? { detail } : {}) };
    this.events.push(ev);
    schedule();
    const self = this;
    return {
      end(extra) {
        if (ev.dur_ms !== null) return;
        ev.dur_ms = Math.max(0, self.at() - ev.at_ms);
        if (extra) ev.detail = { ...(ev.detail || {}), ...extra };
        schedule();
      },
      detail(extra) { if (extra) ev.detail = { ...(ev.detail || {}), ...extra }; },
    };
  }

  /**
   * Record a span that was measured somewhere else and is already over —
   * specifically the worker thread's capture/STT/TTS timings, which are known
   * only after the fact and would otherwise be attributed to the main thread.
   */
  span(name, { at_ms, dur_ms, detail } = {}) {
    if (this.status !== 'running') return this;
    this.events.push({
      kind: 'span', name,
      at_ms: Math.round(Number.isFinite(at_ms) ? at_ms : this.at()),
      dur_ms: Math.round(dur_ms || 0),
      ...(detail ? { detail } : {}),
    });
    schedule();
    return this;
  }

  /** Free-form context for the turn (model, persona, tool count, …). */
  note(extra) {
    if (extra) Object.assign(this.notes, extra);
    schedule();
    return this;
  }

  finish({ status = 'ok', error = null, ...rest } = {}) {
    if (this.status !== 'running') return this;
    clearTimeout(this._timer);
    this.status = status;
    if (error) this.error = String(error);
    Object.assign(this.notes, rest);
    this.total_ms = this.at();
    this.ended_at = new Date().toISOString();
    // An open span at the end means the leg never completed (an aborted run, a
    // barge-in mid-synthesis). Close it at the turn's end and say so, rather
    // than leaving a null that reads as missing data.
    for (const ev of this.events) {
      if (ev.kind === 'span' && ev.dur_ms === null) {
        ev.dur_ms = Math.max(0, this.total_ms - ev.at_ms);
        ev.detail = { ...(ev.detail || {}), unfinished: true };
      }
    }
    this.summary = summarize(this);
    state.live.delete(this.id);
    state.done.unshift(this.toJSON());
    const keep = traceCfg().keep_turns ?? 40;
    if (state.done.length > keep) state.done.length = keep;
    appendJsonl(state.done[0]);
    flush();
    return this;
  }

  toJSON() {
    return {
      id: this.id,
      source: this.source,
      session_id: this.session_id,
      status: this.status,
      started_at: this.started_at,
      ...(this.ended_at ? { ended_at: this.ended_at } : {}),
      utterance: this.utterance,
      ...(this.label ? { label: this.label } : {}),
      total_ms: this.status === 'running' ? this.at() : this.total_ms,
      ...(this.error ? { error: this.error } : {}),
      notes: this.notes,
      ...(this.summary ? { summary: this.summary } : {}),
      events: this.events,
    };
  }
}

/**
 * The turn's numbers, in the order a human debugging latency asks for them:
 * "how long until it started talking", "how long in total", "which leg ate the
 * time". `by_group` sums wall time per stage; `longest` is the answer to the
 * actual question, pre-sorted.
 */
function summarize(tr) {
  const markAt = (name) => {
    const ev = tr.events.find((e) => e.kind === 'mark' && e.name === name);
    return ev ? ev.at_ms : null;
  };
  const spans = tr.events.filter((e) => e.kind === 'span');
  const by_group = {};
  for (const s of spans) {
    const g = groupOf(s.name);
    by_group[g] = (by_group[g] || 0) + (s.dur_ms || 0);
  }

  // Spans nest (a `think` block sits inside a `model.turn`), so summing all of
  // them double-counts. Walking them in start order and keeping only the ones
  // that begin after the previous top-level span ended gives the timeline's
  // outer layer — and `unaccounted_ms` then answers the question that matters:
  // is there time in this turn that NO span explains?
  let accounted = 0;
  let coverEnd = 0;
  for (const s of [...spans].sort((a, b) => a.at_ms - b.at_ms || b.dur_ms - a.dur_ms)) {
    if (s.at_ms >= coverEnd) {
      accounted += s.dur_ms || 0;
      coverEnd = s.at_ms + (s.dur_ms || 0);
    }
  }
  const longest = spans
    .filter((s) => (s.dur_ms || 0) > 0)
    .sort((a, b) => b.dur_ms - a.dur_ms)
    .slice(0, 5)
    .map((s) => ({ name: s.name, dur_ms: s.dur_ms }));

  return {
    total_ms: tr.total_ms,
    // The number the user actually feels: speech ends → HQ starts talking.
    to_first_audio_ms: markAt('audio.first'),
    to_transcript_ms: markAt('transcript.received'),
    to_first_token_ms: markAt('model.first_token'),
    to_first_sentence_ms: markAt('speech.first_sentence'),
    to_reply_done_ms: markAt('agent.done'),
    accounted_ms: accounted,
    // Time inside the turn that no span covers. A large number here means the
    // instrumentation has a blind spot, not that the turn was idle.
    unaccounted_ms: Math.max(0, (tr.total_ms || 0) - accounted),
    by_group,
    longest,
  };
}

// ---- percentile roll-up across finished turns --------------------------------

const pct = (sorted, p) => {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
};

// Across the retained turns, so a single slow outlier is visibly an outlier and
// a genuinely slow stage shows up as a slow median.
function rollup(turns) {
  const keys = ['total_ms', 'to_first_audio_ms', 'to_transcript_ms', 'to_first_token_ms', 'to_first_sentence_ms'];
  const out = { turns: turns.length };
  for (const k of keys) {
    const vals = turns.map((t) => t.summary?.[k]).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    if (vals.length) out[k] = { n: vals.length, p50: pct(vals, 50), p95: pct(vals, 95), max: vals[vals.length - 1] };
  }
  const groups = {};
  for (const t of turns) {
    for (const [g, ms] of Object.entries(t.summary?.by_group || {})) {
      (groups[g] ??= []).push(ms);
    }
  }
  out.by_group = {};
  for (const [g, vals] of Object.entries(groups)) {
    vals.sort((a, b) => a - b);
    out.by_group[g] = { n: vals.length, p50: pct(vals, 50), p95: pct(vals, 95), max: vals[vals.length - 1] };
  }
  return out;
}

export function snapshot() {
  const live = [...state.live.values()].map((t) => t.toJSON());
  return {
    updated_at: new Date().toISOString(),
    legend: {
      clock: 'at_ms is milliseconds since the start of speech (t0) for voice turns, or since the request for typed turns',
      spans: 'dur_ms null = still running; spans nest (think and gen.* sit inside a model.turn), so by_group sums overlap — accounted_ms/unaccounted_ms use only the outer layer',
      groups: 'capture=mic+VAD endpointing, stt=speech-to-text, context=system prompt build, sdk=Agent SDK child startup and the waits around each round trip, model=model round trips, think=extended thinking, gen=generating text/tool arguments, tool=HQ tool execution, confirm=waiting on the user, tts=speech synthesis, playback=browser audio',
    },
    running: live,
    stats: rollup(state.done),
    turns: state.done,
  };
}

// ---- file output --------------------------------------------------------------

function schedule() {
  if (!traceEnabled() || state.timer) return;
  state.timer = setTimeout(() => { state.timer = null; flush(); }, traceCfg().flush_ms ?? 120);
  state.timer.unref?.();
}

let warned = false;
function flush() {
  if (!traceEnabled()) return;
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  const file = traceFile();
  const body = JSON.stringify(snapshot(), null, 2);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    // Write-then-rename so a reader tailing the file never parses a half-written
    // document. If the rename is refused (a Windows reader holding the target
    // open), fall back to writing in place — a torn read beats no trace at all.
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, body);
    try { renameSync(tmp, file); } catch { writeFileSync(file, body); }
  } catch (e) {
    if (!warned) { warned = true; console.warn('[os/trace] could not write the trace file:', e.message); }
  }
}

function appendJsonl(turn) {
  if (!traceEnabled() || traceCfg().jsonl === false) return;
  try {
    mkdirSync(traceDir(), { recursive: true });
    appendFileSync(jsonlFile(), `${JSON.stringify(turn)}\n`);
  } catch { /* the ring buffer in the JSON file is the primary record */ }
}

// ---- public entry points -------------------------------------------------------

/**
 * Start tracing one turn. Returns null when tracing is off, so every call site
 * uses `tr?.mark(...)` and instrumentation costs nothing when disabled.
 */
export function startTrace(opts) {
  if (!traceEnabled()) return null;
  try { return new Trace(opts); } catch { return null; }
}

/** Everything the /api/os/trace route serves. */
export function readTrace() { return snapshot(); }

/** Tests only: forget every recorded turn. */
export function resetTrace() {
  for (const t of state.live.values()) clearTimeout(t._timer);
  state.live.clear();
  state.done.length = 0;
  state.seq = 0;
}
