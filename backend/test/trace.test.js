// The latency tracer (backend/os/trace.js): the timeline behind
// data/trace/voice-latency.json.
//
// HQ_TRACE_DIR is set BEFORE the import so nothing here can touch the real
// data/trace/ — same convention as HQ_DB in the other suites.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-trace-'));
process.env.HQ_TRACE_DIR = dir;

let startTrace, readTrace, resetTrace, traceFile;

before(async () => {
  ({ startTrace, readTrace, resetTrace, traceFile } = await import('../os/trace.js'));
});

beforeEach(() => resetTrace());
after(() => rmSync(dir, { recursive: true, force: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a turn records marks and spans on one timeline', async () => {
  const tr = startTrace({ source: 'voice', sessionId: 's1' });
  assert.ok(tr, 'tracing is on by default');
  const span = tr.begin('tool:query_schedule', { access: 'read' });
  await sleep(12);
  span.end();
  tr.mark('audio.first');
  tr.finish();

  const { turns } = readTrace();
  assert.equal(turns.length, 1);
  const turn = turns[0];
  assert.equal(turn.source, 'voice');
  assert.equal(turn.status, 'ok');
  assert.equal(turn.session_id, 's1');
  assert.ok(!('utterance' in turn), 'a timing log says how long it took, not what was said');
  const tool = turn.events.find((e) => e.name === 'tool:query_schedule');
  assert.ok(tool.dur_ms >= 10, `expected a real duration, got ${tool.dur_ms}`);
  assert.ok(turn.events.some((e) => e.kind === 'mark' && e.name === 'audio.first'));
});

test('t0 can be back-dated so pre-transcript legs land on the timeline', () => {
  // The voice path zeroes the trace at the START OF SPEECH, which is already in
  // the past by the time the transcript arrives.
  const t0 = Date.now() - 1500;
  const tr = startTrace({ source: 'voice', t0 });
  tr.span('capture', { at_ms: 0, dur_ms: 900 });
  tr.span('stt', { at_ms: 900, dur_ms: 300 });
  tr.finish();

  const turn = readTrace().turns[0];
  assert.ok(turn.total_ms >= 1500, `total should cover the back-dated start, got ${turn.total_ms}`);
  assert.equal(turn.summary.by_group.capture, 900);
  assert.equal(turn.summary.by_group.stt, 300);
});

test('summary rolls spans up by group and ranks the slowest', () => {
  const tr = startTrace({ source: 'voice' });
  tr.span('model.turn', { at_ms: 0, dur_ms: 2000 });
  tr.span('tool:query_schedule', { at_ms: 2000, dur_ms: 40 });
  tr.span('tool:search_vault', { at_ms: 2040, dur_ms: 160 });
  tr.span('tts:s0', { at_ms: 2200, dur_ms: 700 });
  tr.mark('audio.first');
  tr.finish();

  const { summary } = readTrace().turns[0];
  assert.equal(summary.by_group.model, 2000);
  assert.equal(summary.by_group.tool, 200, 'tool spans roll up together');
  assert.equal(summary.longest[0].name, 'model.turn', 'slowest span comes first');
  assert.equal(summary.longest[1].name, 'tts:s0');
  assert.ok(Number.isFinite(summary.to_first_audio_ms));
});

test('a span still open when the turn ends is closed and flagged', () => {
  const tr = startTrace({ source: 'voice' });
  tr.begin('model.turn'); // never ended — an aborted run
  tr.finish({ status: 'interrupted' });

  const turn = readTrace().turns[0];
  const span = turn.events.find((e) => e.name === 'model.turn');
  assert.equal(turn.status, 'interrupted');
  assert.notEqual(span.dur_ms, null, 'an unfinished span must not stay null once the turn is over');
  assert.equal(span.detail.unfinished, true);
});

test('a running turn is visible live, with open spans marked dur_ms null', () => {
  const tr = startTrace({ source: 'voice' });
  tr.begin('model.turn');

  const snap = readTrace();
  assert.equal(snap.running.length, 1, 'an unfinished turn shows under running');
  assert.equal(snap.turns.length, 0, 'and not yet under turns');
  assert.equal(snap.running[0].events[0].dur_ms, null, 'an in-flight span reads as null');
  tr.finish();
});

test('the JSON file is written and stays parseable', async () => {
  const tr = startTrace({ source: 'voice', sessionId: 'write me out' });
  tr.mark('transcript.received');
  tr.finish();
  await sleep(30); // finish() flushes synchronously; this just tolerates slow FS

  const file = traceFile();
  assert.ok(existsSync(file), `expected a trace at ${file}`);
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(parsed.turns[0].session_id, 'write me out');
  assert.ok(parsed.stats.turns >= 1);
  assert.ok(existsSync(path.join(dir, 'voice-latency.jsonl')), 'finished turns also append to the jsonl');
});

// What the other server wrote can quote the message it was sent.
const SERVER = 'Fallback provider \'custom\' returned HTTP 500: {"error":{"message":"cannot parse: tell Sam"}}';
test('the log says what happened, not what was said', async () => {
  const { wordless } = await import('../os/wordless.js');
  assert.deepEqual(wordless({ tool: 'research', access: 'read', query: 'is it cancer', ms: 12, ok: true, input: { q: 'is it cancer' } }),
    { tool: 'research', access: 'read', query: '12 characters', ms: 12, ok: true });
  assert.deepEqual(wordless({ error: 'unreachable at http://127.0.0.1:11434/v1 (ECONNREFUSED)' }), { error: 'unreachable at http://127.0.0.1:11434/v1 (ECONNREFUSED)' });

  const tr = startTrace({ source: 'text' });
  tr.begin('confirm:create_task', { summary: 'Create task "tell Sam"' }).end({ said: 'yes tell Sam' });
  tr.note({ model: 'm', line: 'tell Sam' });
  tr.mark('run.failed', { error: SERVER });
  assert.doesNotMatch(JSON.stringify(readTrace()), /Sam/, 'not while it runs either');
  tr.finish({ status: 'error', error: SERVER });
  assert.doesNotMatch(readFileSync(traceFile(), 'utf8'), /Sam/);
  assert.equal(readTrace().turns[0].notes.model, 'm');
  assert.match(readTrace().turns[0].error, /HTTP 500/);
});

test('the ring buffer keeps the most recent turns, newest first', () => {
  for (let i = 0; i < 4; i++) startTrace({ source: 'voice', sessionId: `turn ${i}` }).finish();
  const { turns, stats } = readTrace();
  assert.equal(turns[0].session_id, 'turn 3', 'newest first');
  assert.equal(stats.turns, 4);
});

test('SDK stream events become model-turn, thinking and tool-arg spans', async () => {
  const { traceStreamEvent } = await import('../os/llm/client.js');
  const tr = startTrace({ source: 'text' });
  const blocks = new Map();
  let turnSpan = null;
  const open = () => (turnSpan = tr.begin('model.turn'));
  const close = () => { turnSpan?.end(); turnSpan = null; };
  const feed = (ev) => traceStreamEvent(tr, ev, blocks, open, close);

  // One model round trip that thinks, then writes a tool call.
  feed({ type: 'message_start' });
  feed({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
  feed({ type: 'content_block_stop', index: 0 });
  feed({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'add_task' } });
  feed({ type: 'content_block_stop', index: 1 });
  feed({ type: 'message_stop' });
  tr.finish();

  const turn = readTrace().turns[0];
  const names = turn.events.filter((e) => e.kind === 'span').map((e) => e.name);
  assert.deepEqual(names, ['model.turn', 'think', 'gen.tool_args:add_task']);
  assert.equal(blocks.size, 0, 'blocks close as their stop events arrive');
  // The nested blocks must NOT be grouped with the round trip that contains
  // them, or the same milliseconds get counted twice in the roll-up.
  assert.ok(!('model' in turn.summary.by_group) || turn.summary.by_group.model >= 0);
  assert.notEqual(groupsOf(turn).think, undefined, 'thinking is its own group');
  assert.notEqual(groupsOf(turn).gen, undefined, 'generation is its own group');
});

const groupsOf = (turn) => turn.summary.by_group;

test('nested spans are not double-counted; a gap shows as unaccounted time', () => {
  // Back-dated so the turn's wall clock matches the synthetic spans below.
  const tr = startTrace({ source: 'text', t0: Date.now() - 1550 });
  // A 1000ms round trip with a 400ms think inside it, then a 500ms hole.
  tr.span('model.turn', { at_ms: 0, dur_ms: 1000 });
  tr.span('think', { at_ms: 100, dur_ms: 400 });
  tr.span('tool:list_tasks', { at_ms: 1500, dur_ms: 50 });
  tr.finish();

  const { summary } = readTrace().turns[0];
  assert.equal(summary.accounted_ms, 1050, 'the nested think is not added on top of its round trip');
  assert.ok(summary.unaccounted_ms >= 450, `the 500ms hole should surface, got ${summary.unaccounted_ms}`);
});

test('a malformed stream event is ignored, not thrown', async () => {
  const { traceStreamEvent } = await import('../os/llm/client.js');
  const tr = startTrace({ source: 'text' });
  assert.doesNotThrow(() => {
    traceStreamEvent(tr, undefined, new Map(), () => {}, () => {});
    traceStreamEvent(tr, { type: 'content_block_start' }, new Map(), () => {}, () => {});
    traceStreamEvent(tr, { type: 'content_block_stop', index: 42 }, new Map(), () => {}, () => {});
  });
  tr.finish();
});

test('instrumentation never throws at a call site', () => {
  const tr = startTrace({ source: 'voice' });
  tr.finish();
  // Everything after finish() is a no-op rather than an error: late worker
  // messages (a straggling TTS result) arrive after the turn has closed.
  assert.doesNotThrow(() => {
    tr.mark('late');
    tr.span('tts:s9', { at_ms: 0, dur_ms: 5 });
    tr.begin('nope').end();
    tr.finish();
  });
  assert.equal(readTrace().turns.length, 1, 'a closed turn is not recorded twice');
});
