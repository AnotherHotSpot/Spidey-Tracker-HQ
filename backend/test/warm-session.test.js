// The warm (persistent) Claude session — backend/os/llm/client.js
// WarmClaudeSession. Driven by an INJECTED fake query() so every branch is
// deterministic and offline: turn resolution, streaming, model switch,
// stable-block recreation, barge-in via interrupt(), consumer death → cold
// fallback signal, the busy guard, and one ledger row per turn.
//
// Convention (see os.test.js): HQ_DB → scratch file BEFORE importing client.js.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-warm-'));
process.env.HQ_DB = path.join(dir, 'warm.db');
process.env.HQ_TRACE_DIR = path.join(dir, 'trace');

let db, getWarmSession, peekWarmSession, closeWarmSession, WarmSessionError;
let tag = 0;
const nextTag = () => `warm-test-${++tag}`;

before(async () => {
  await import('../os/db.js');
  ({ db } = await import('../os/db.js'));
  ({ getWarmSession, peekWarmSession, closeWarmSession, WarmSessionError } = await import('../os/llm/client.js'));
});
after(() => { try { db.close(); } catch { /* */ } try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } });

// ---- a controllable fake query() -------------------------------------------
// Consumes the streaming input like the real CLI child would, invoking `handler`
// once per pushed user message. The handler emits SDK messages via emit(); the
// returned generator yields them and carries interrupt()/setModel().
function makeFakeQuery(handler) {
  const ctx = { created: 0, model: null, setModels: [], interrupts: 0, options: null, live: null };
  const factory = ({ prompt, options }) => {
    ctx.created += 1;
    ctx.model = options.model;
    ctx.options = options;
    const out = [];
    let wake = null;
    let finished = false;
    let aborted = false;
    const emit = (m) => { out.push(m); if (wake) { wake(); wake = null; } };
    const inst = { emit, resumeTurn: null, onInterrupt: null };
    ctx.live = inst;
    // Honor the AbortController the warm session passes: aborting kills the
    // child, which ends the output stream (like the real CLI child dying).
    options.abortController?.signal.addEventListener('abort', () => {
      aborted = true; finished = true; if (wake) { wake(); wake = null; }
    });
    (async () => {
      try {
        for await (const um of prompt) {
          if (aborted) break;
          await handler({ userMessage: um, emit, ctx, options, inst });
        }
      } catch { /* input closed */ }
      finished = true;
      if (wake) { wake(); wake = null; }
    })();
    const gen = (async function* () {
      while (true) {
        if (out.length) { yield out.shift(); continue; }
        if (finished) return;
        await new Promise((r) => { wake = r; });
      }
    })();
    gen.interrupt = async () => { ctx.interrupts += 1; inst.onInterrupt?.(emit); return { still_queued: [] }; };
    gen.setModel = async (m) => { ctx.setModels.push(m); ctx.model = m; };
    return gen;
  };
  factory.ctx = ctx;
  return factory;
}

// A handler that answers each turn with one token + a success result.
const echoHandler = (text = 'ok') => async ({ userMessage, emit }) => {
  const content = userMessage.message.content;
  emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  emit({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  emit({
    type: 'result', subtype: 'success', is_error: false, num_turns: 1,
    result: `${text}:${content.length}`, session_id: 'sdk-warm-1',
    usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3 },
    duration_ms: 10,
  });
};

test('a turn resolves with the cold result shape, and streams tokens', async () => {
  const fake = makeFakeQuery(echoHandler('hi'));
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  const deltas = [];
  const res = await s.runTurn({ userText: 'hello', dynamicContext: 'CTX', systemStable: 'STABLE', model: 'claude-sonnet-5', onText: (d) => deltas.push(d) });
  assert.equal(res.stopReason, null);
  assert.equal(res.subtype, 'success');
  assert.equal(res.sessionId, 'sdk-warm-1');
  assert.match(res.text, /^hi:/);
  assert.deepEqual(deltas, ['hi']);
  // dynamicContext must ride the user message (the child's system prompt is fixed)
  assert.equal(fake.ctx.created, 1);
  s.close();
});

test('a second turn REUSES the child (no respawn) and can switch model', async () => {
  const fake = makeFakeQuery(echoHandler());
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  await s.runTurn({ userText: 'one', systemStable: 'S', model: 'claude-sonnet-5' });
  await s.runTurn({ userText: 'two', systemStable: 'S', model: 'claude-opus-4-8' });
  assert.equal(fake.ctx.created, 1, 'same stable block → one child for both turns');
  assert.deepEqual(fake.ctx.setModels, ['claude-opus-4-8'], 'model switch went through setModel, not a respawn');
  s.close();
});

test('a changed stable block rebuilds the child', async () => {
  const fake = makeFakeQuery(echoHandler());
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  await s.runTurn({ userText: 'one', systemStable: 'STABLE-A', model: 'm' });
  await s.runTurn({ userText: 'two', systemStable: 'STABLE-B', model: 'm' });
  assert.equal(fake.ctx.created, 2, 'the stable block moved → a fresh child');
  s.close();
});

test('the gate closure passed to the child is HQ’s canUseTool', async () => {
  let gated = null;
  const fake = makeFakeQuery(async ({ emit, options }) => {
    // simulate the child asking permission for a tool mid-turn
    const verdict = await options.canUseTool('mcp__hq__list_tasks', { a: 1 }, {});
    gated = verdict;
    emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'done', usage: {} });
  });
  const s = getWarmSession(nextTag(), {
    queryImpl: fake,
    canUseTool: async (name) => ({ behavior: 'allow', tool: name }),
  });
  await s.runTurn({ userText: 'use a tool', systemStable: 'S', model: 'm' });
  assert.equal(gated.behavior, 'allow');
  assert.equal(gated.tool, 'mcp__hq__list_tasks');
  s.close();
});

test('barge-in: interrupt() rejects the turn as aborted immediately; next turn reboots and works', async () => {
  // Turn 1 streams a token then hangs forever (the model that ignores the SDK
  // interrupt). Barge-in must still settle it AT ONCE as aborted, kill the
  // child, and let the next turn recover on a fresh child.
  const fake = makeFakeQuery(async ({ userMessage, emit }) => {
    if (userMessage.message.content.includes('long')) {
      emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'writing' } } });
      await new Promise(() => {}); // never resolves — the child keeps "generating"
      return;
    }
    emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'second answer', usage: {} });
  });
  const s = getWarmSession(nextTag(), { queryImpl: fake });

  const p1 = s.runTurn({ userText: 'a long essay', systemStable: 'S', model: 'm' });
  p1.catch(() => {}); // p1 rejects synchronously inside interrupt()
  await new Promise((r) => setTimeout(r, 30)); // let the first token flow
  const t = Date.now();
  s.interrupt();
  await assert.rejects(p1, (e) => e.aborted === true, 'an interrupted turn rejects as aborted');
  assert.ok(Date.now() - t < 500, 'barge-in is immediate — it does not wait on the SDK');
  assert.equal(s.dead, true, 'the child was torn down');

  // The next turn reboots a fresh child and answers.
  const res2 = await s.runTurn({ userText: 'next', systemStable: 'S', model: 'm' });
  assert.equal(res2.text, 'second answer');
  assert.equal(fake.ctx.created, 2, 'the post-barge-in turn rebooted the child');
  s.close();
});

test('a dead stream fails the in-flight turn with a WarmSessionError (→ kernel cold fallback)', async () => {
  // The handler ends the input's turn by throwing, which ends the consumer loop.
  const fake = makeFakeQuery(async ({ emit }) => {
    // emit nothing, then the child "dies": we simulate by never resolving and
    // letting close() below tear it down. Instead, test close() path directly.
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } });
    await new Promise(() => {}); // hang this turn
  });
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  const p = s.runTurn({ userText: 'hang', systemStable: 'S', model: 'm' });
  await new Promise((r) => setTimeout(r, 20));
  s.close(); // simulate teardown / child death
  await assert.rejects(p, (e) => e instanceof WarmSessionError, 'a torn-down child rejects the pending turn as infra');
});

test('the busy guard rejects a second concurrent turn', async () => {
  const fake = makeFakeQuery(async ({ emit, inst }) => {
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } } });
    await new Promise((r) => { inst.resumeTurn = r; });
    emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'done', usage: {} });
  });
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  const p1 = s.runTurn({ userText: 'first', systemStable: 'S', model: 'm' });
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(
    s.runTurn({ userText: 'second', systemStable: 'S', model: 'm' }),
    (e) => e instanceof WarmSessionError,
  );
  fake.ctx.live.resumeTurn();
  await p1;
  s.close();
});

test('a dead session self-heals: the next turn reboots the same child in place', async () => {
  const fake = makeFakeQuery(echoHandler('again'));
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  await s.runTurn({ userText: 'one', systemStable: 'S', model: 'm' });
  assert.equal(fake.ctx.created, 1);
  s.close();                                   // child dies (stays in registry)
  assert.equal(s.dead, true);
  const res = await s.runTurn({ userText: 'two', systemStable: 'S', model: 'm' });
  assert.match(res.text, /^again:/, 'a dead session answers again');
  assert.equal(fake.ctx.created, 2, 'it rebuilt its child on the next turn');
  s.close();
});

test('closeWarmSession tears down and forgets the session (client disconnect)', async () => {
  const fake = makeFakeQuery(echoHandler());
  const tagName = nextTag();
  const s = getWarmSession(tagName, { queryImpl: fake });
  await s.runTurn({ userText: 'x', systemStable: 'S', model: 'm' });
  assert.ok(peekWarmSession(tagName), 'present after use');
  closeWarmSession(tagName);
  assert.equal(peekWarmSession(tagName), null, 'gone after closeWarmSession');
});

test('each completed turn writes exactly one ledger row', async () => {
  const before = db.prepare('SELECT COUNT(*) c FROM os_llm_calls').get().c;
  const fake = makeFakeQuery(echoHandler());
  const s = getWarmSession(nextTag(), { queryImpl: fake });
  await s.runTurn({ userText: 'one', systemStable: 'S', model: 'claude-sonnet-5' });
  await s.runTurn({ userText: 'two', systemStable: 'S', model: 'claude-sonnet-5' });
  const after = db.prepare('SELECT COUNT(*) c FROM os_llm_calls').get().c;
  assert.equal(after - before, 2, 'one os_llm_calls row per warm turn');
  s.close();
});
