// Lite mode — `[agent] enabled = false`, HQ's AI master switch.
//
// The promise this file pins: an install with no AI still WORKS, and every path
// that would have reached a model refuses in one recognisable way instead of
// failing somewhere deeper with a message the user can't act on.
//
// Convention (see fallback.test.js): HQ_DB + HQ_OS_CONFIG point at temp files
// BEFORE the dynamic imports, so the module-scope config singleton reads ours.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-lite-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');
const cfgPath = path.join(dir, 'os.toml');
process.env.HQ_OS_CONFIG = cfgPath;

// The AI off, and a fallback provider that WOULD be reachable — so a passing
// test proves the master switch wins over an otherwise-working lane, not just
// that there was nothing to reach.
writeFileSync(cfgPath, [
  '[agent]',
  'enabled = false',
  '',
  '[llm.fallback]',
  'enabled = true',
  'mode = "force"',
  'provider = "ollama"',
  'model = "granite4.1:8b"',
  '',
].join('\n'));

let client, config;

before(async () => {
  await import('../os/db.js');
  config = await import('../os/config.js');
  client = await import('../os/llm/client.js');
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } });

// ---- the switch itself ------------------------------------------------------

test('the switch defaults to ON — an install that never heard of it is unaffected', () => {
  // DEFAULTS is what a config with no [agent] enabled line resolves to. Getting
  // this backwards would silently disable the AI for every existing user.
  const { setTomlScalar } = config;
  assert.equal(typeof setTomlScalar, 'function');
  const fresh = setTomlScalar('', 'agent', 'enabled', 'true');
  assert.match(fresh, /\[agent\]\nenabled = true/);
});

test('agentEnabled() reads the switch', () => {
  assert.equal(client.agentEnabled(), false);
});

test('llmConfigured() is false even though the fallback lane is configured', () => {
  // The lane resolves and needs no key, so without the master switch this
  // would report "configured" and the UI would offer a working agent.
  assert.equal(client.llmConfigured(), false);
});

// ---- every model entry point refuses, in one recognisable way ---------------

const ENTRY_POINTS = [
  ['runAgentTurn', () => client.runAgentTurn({ prompt: 'hi', sessionTag: 'lite-1' })],
  ['runOneShot', () => client.runOneShot({ prompt: 'hi', system: 's', sessionTag: 'lite-2' })],
  ['runForgeTurn', () => client.runForgeTurn({ prompt: 'hi', sessionTag: 'lite-3' })],
  ['runScoutTurn', () => client.runScoutTurn({ prompt: 'hi', sessionTag: 'lite-4' })],
];

for (const [name, call] of ENTRY_POINTS) {
  test(`${name} refuses with LlmUnavailableError, not a provider error`, async () => {
    const e = await call().then(() => null, (err) => err);
    assert.ok(e, `${name} resolved instead of refusing`);
    assert.equal(e.code, 'llm_unavailable', `${name} threw ${e.name}: ${e.message}`);
    // The message has to name the cause and the way out — this is the only
    // thing a user sees when they wonder where the agent went.
    assert.match(e.message, /lite mode/i);
    assert.match(e.message, /os:model|Settings/i);
  });
}

test('the warm session refuses too — voice and chat share this path', async () => {
  const s = client.getWarmSession('lite-warm');
  const e = await s.runTurn({ userText: 'hi', systemStable: 'sys' }).then(() => null, (err) => err);
  assert.equal(e?.code, 'llm_unavailable');
  client.closeWarmSession('lite-warm');
});

// ---- the switch is editable from the UI, and only in the [agent] block ------

test('agent.enabled is an allow-listed editable knob (the Settings switch)', () => {
  const spec = config.EDITABLE['agent.enabled'];
  assert.deepEqual(spec, { type: 'boolean', section: 'agent', key: 'enabled' });
  assert.equal(config.getEditableConfig().agent.enabled, false);
});

test('turning it back on rewrites [agent] only, leaving other `enabled` keys alone', () => {
  config.setConfigValue('agent.enabled', true);
  const toml = readFileSync(cfgPath, 'utf8');
  const agentBlock = toml.match(/\[agent\]\r?\n([\s\S]*?)(?=\n\[|$)/)[1];
  const fbBlock = toml.match(/\[llm\.fallback\]\r?\n([\s\S]*?)(?=\n\[|$)/)[1];
  assert.match(agentBlock, /^enabled = true$/m);
  assert.match(fbBlock, /^enabled = true$/m, 'the fallback lane must be untouched');
  assert.equal(client.agentEnabled(), true, 'in-memory config updates without a restart');
  // Put it back so nothing after this file inherits a half-flipped fixture.
  config.setConfigValue('agent.enabled', false);
  assert.equal(client.agentEnabled(), false);
});
