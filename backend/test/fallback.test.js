// The fallback lane (backend/os/llm/fallback.js): provider resolution from
// presets, the OpenAI-compatible tool loop against a scripted local server
// (mutate call -> kernel-style deny -> final answer), SSE streaming reassembly,
// per-session transcript memory, and client.js's force-mode routing — all
// without the Agent SDK or any real provider.
// Convention: HQ_DB + HQ_OS_CONFIG point at temp files BEFORE dynamic imports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-fallback-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');
const cfgPath = path.join(dir, 'os.toml');
process.env.HQ_OS_CONFIG = cfgPath;

// Scripted OpenAI-compatible server: shift one canned response per request,
// remembering each parsed request body for assertions.
const responses = [];
const requests = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    requests.push({ url: req.url, body: JSON.parse(body) });
    const next = responses.shift() || { error: 'script exhausted' };
    res.writeHead(next.status || 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(next.payload ?? next));
  });
});

const reply = (content, finish = 'stop') => ({
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
});
const toolCallReply = (name, args) => ({
  choices: [{
    index: 0,
    message: {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
    finish_reason: 'tool_calls',
  }],
  usage: { prompt_tokens: 20, completion_tokens: 8 },
});

let db, fb, client;

before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  writeFileSync(cfgPath, [
    '[llm.fallback]',
    'enabled = true',
    'mode = "force"',
    'provider = "custom"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
    'model = "test-model"',
    'reasoning_effort = "none"',
    '',
  ].join('\n'));
  ({ db } = await import('../os/db.js'));
  fb = await import('../os/llm/fallback.js');
  client = await import('../os/llm/client.js');
});

after(() => {
  server.close();
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

// --- provider resolution (pure — independent of the test config) ---------

test('resolveProvider fills presets and honors overrides', () => {
  const openai = fb.resolveProvider({ provider: 'openai' });
  assert.equal(openai.base_url, 'https://api.openai.com/v1');
  assert.equal(openai.api_key_env, 'OPENAI_API_KEY');
  assert.equal(openai.model, 'gpt-4o-mini');

  const ollama = fb.resolveProvider({ provider: 'ollama', model: 'qwen3' });
  assert.equal(ollama.api_key_env, ''); // local — keyless
  assert.equal(ollama.model, 'qwen3');
  assert.match(ollama.base_url, /127\.0\.0\.1:11434\/v1$/);

  const gemini = fb.resolveProvider({ provider: 'gemini' });
  assert.match(gemini.base_url, /generativelanguage\.googleapis\.com.*openai$/);

  // custom without base_url/model is not a usable target
  assert.equal(fb.resolveProvider({ provider: 'custom' }), null);
  assert.equal(fb.resolveProvider({ provider: 'nope' }), null);

  // reasoning_effort passes through when set, defaults to '' (field not sent)
  assert.equal(fb.resolveProvider({ provider: 'ollama', reasoning_effort: 'none' }).reasoning_effort, 'none');
  assert.equal(fb.resolveProvider({ provider: 'ollama' }).reasoning_effort, '');
});

test('fallbackConfigured demands the key env var when the preset names one', async () => {
  const { getOsConfig } = await import('../os/config.js');
  const live = getOsConfig().llm.fallback; // mutate in place, restore after
  const saved = { ...live };
  const hadKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    Object.assign(live, { enabled: true, provider: 'openai', base_url: '', model: '', api_key_env: '' });
    assert.equal(fb.fallbackConfigured(), false);
    process.env.OPENAI_API_KEY = 'sk-test';
    assert.equal(fb.fallbackConfigured(), true);
  } finally {
    if (hadKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = hadKey;
    Object.assign(live, saved);
  }
});

// --- the tool loop --------------------------------------------------------

test('tool loop: mutate call is gated, deny becomes tool-result data, final text returned', async () => {
  responses.push(
    toolCallReply('create_task', { title: 'buy milk' }),
    reply('Understood — the task was not created.')
  );
  const gateCalls = [];
  const res = await fb.runFallbackTurn({
    prompt: 'add a task to buy milk',
    systemStable: 'You are Spidey.',
    systemVolatile: 'Now: test',
    sessionTag: 'sess-tools',
    canUseTool: (name, input) => {
      gateCalls.push({ name, input });
      return Promise.resolve({ behavior: 'deny', message: 'Not confirmed.' });
    },
  });
  assert.equal(res.text, 'Understood — the task was not created.');
  assert.equal(res.numTurns, 2);
  assert.equal(res.subtype, 'success');
  assert.equal(res.sessionId, null); // never clobbers the SDK resume id
  // the gate saw the kernel-style prefixed name
  assert.deepEqual(gateCalls, [{ name: 'mcp__hq__create_task', input: { title: 'buy milk' } }]);
  // the second request carried the assistant tool_calls turn + the deny as tool data
  const second = requests.at(-1).body;
  const toolMsg = second.messages.find((m) => m.role === 'tool');
  assert.equal(toolMsg.tool_call_id, 'call_1');
  assert.match(toolMsg.content, /Not confirmed/);
  // the configured reasoning_effort rides every request
  assert.equal(second.reasoning_effort, 'none');
  // usage summed across both rounds
  assert.equal(res.usage.input_tokens, 30);
  assert.equal(res.usage.output_tokens, 13);
});

test('every request asks for a stream, even with no onText listener', () => {
  // Not cosmetic: undici's 300s headers timeout fires mid-generation on a slow
  // local model unless the server is streaming. Regression guard for that.
  assert.equal(requests.at(-1).body.stream, true);
});

test('ledger row is written with fallback billing', () => {
  const row = db.prepare(
    "SELECT * FROM os_llm_calls WHERE billing = 'fallback:custom' ORDER BY id DESC LIMIT 1"
  ).get();
  assert.ok(row, 'expected a fallback ledger row');
  assert.equal(row.model, 'test-model');
  assert.equal(row.session_id, 'sess-tools');
  assert.equal(row.num_turns, 2);
  assert.match(row.tool_calls_json, /create_task/);
});

test('transcript memory: the next turn on the same session includes the last exchange', async () => {
  responses.push(reply('Milk is still not on the list.'));
  await fb.runFallbackTurn({
    prompt: 'did you add it?',
    systemStable: 'You are Spidey.',
    sessionTag: 'sess-tools',
  });
  const msgs = requests.at(-1).body.messages;
  assert.ok(msgs.some((m) => m.role === 'user' && m.content === 'add a task to buy milk'));
  assert.ok(msgs.some((m) => m.role === 'assistant' && /not created/.test(m.content)));
  assert.equal(msgs.at(-1).content, 'did you add it?');
});

test('noteClaudeTurn shadow-records so a failover keeps context', async () => {
  fb.noteClaudeTurn('sess-shadow', 'remember the number 41', 'Noted: 41.');
  responses.push(reply('The number was 41.'));
  await fb.runFallbackTurn({ prompt: 'what number?', systemStable: 's', sessionTag: 'sess-shadow' });
  const msgs = requests.at(-1).body.messages;
  assert.ok(msgs.some((m) => m.role === 'assistant' && m.content === 'Noted: 41.'));
});

// --- SSE streaming ---------------------------------------------------------

test('SSE stream: deltas reach onText and tool_call fragments reassemble', async () => {
  const sse = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"}}]}',
    'data: {"choices":[{"index":0,"delta":{"content":"lo!"}}]}',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":2}}',
    'data: [DONE]',
    '',
  ].join('\n\n');
  const fetchImpl = async () =>
    new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  let streamed = '';
  const res = await fb.runFallbackTurn({
    prompt: 'hi', systemStable: 's', sessionTag: 'sess-sse',
    onText: (d) => { streamed += d; },
    fetchImpl,
  });
  assert.equal(streamed, 'Hello!');
  assert.equal(res.text, 'Hello!');
  assert.equal(res.usage.input_tokens, 7);
  assert.equal(res.stopReason, 'stop');
});

test('unreachable provider throws LlmUnavailableError (kernel maps it to llm_unavailable)', async () => {
  const fetchImpl = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(
    fb.runFallbackTurn({ prompt: 'x', systemStable: 's', sessionTag: 'sess-err', fetchImpl }),
    client.LlmUnavailableError
  );
});

// --- client.js routing ------------------------------------------------------

test('force mode routes runAgentTurn through the fallback lane (no SDK involved)', async () => {
  responses.push(reply('Forced lane says hi.'));
  const res = await client.runAgentTurn({
    prompt: 'hello', systemStable: 'sys', systemVolatile: 'now', sessionTag: 'sess-force', plain: true,
  });
  assert.equal(res.text, 'Forced lane says hi.');
  assert.equal(requests.at(-1).body.model, 'test-model');
});

test('force mode routes runOneShot too, and llmConfigured is true via the fallback alone', async () => {
  responses.push(reply('{"ok":true}'));
  const text = await client.runOneShot({ prompt: 'p', system: 's', sessionTag: 'sess-oneshot' });
  assert.equal(text, '{"ok":true}');
  // no tools ever offered on the plain one-shot
  assert.equal(requests.at(-1).body.tools, undefined);
  assert.equal(client.llmConfigured(), true);
});
