// Persona dials (wit/depth → prompt) and the conversation-ending phrase matcher.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-persona-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

let styleInstruction, isConversationEnd;
before(async () => {
  await import('../os/db.js');
  ({ styleInstruction } = await import('../os/agent/context.js'));
  ({ isConversationEnd } = await import('../os/voice/sentences.js'));
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('styleInstruction maps low vs high wit to distinct guidance', () => {
  assert.match(styleInstruction(0, 50), /strictly factual/i);
  assert.match(styleInstruction(100, 50), /genuinely witty/i);
});

test('styleInstruction maps low vs high depth to concise vs in-depth', () => {
  assert.match(styleInstruction(50, 0), /one or two sentences/i);
  assert.match(styleInstruction(50, 100), /in depth/i);
});

test('styleInstruction clamps out-of-range and defaults to a usable block', () => {
  assert.match(styleInstruction(999, -5), /genuinely witty/i); // wit clamps to 100
  assert.match(styleInstruction(), /Wit:/);                     // defaults 50/50
});

test('isConversationEnd matches closers, including "… jarvis", but not real requests', () => {
  for (const s of [
    "that's all", 'thanks', 'thank you', 'thank you very much', 'goodbye', 'bye',
    'nevermind', 'never mind', 'thanks jarvis', 'that will be all', 'stop listening',
    "we're done", 'nothing else',
  ]) {
    assert.equal(isConversationEnd(s), true, `should end: "${s}"`);
  }
  for (const s of [
    'thanks, now schedule the meeting', 'what tasks are due today', 'add milk to the list',
    'tell me a joke', 'is that all my events today', 'thank the team for me',
  ]) {
    assert.equal(isConversationEnd(s), false, `should NOT end: "${s}"`);
  }
});
