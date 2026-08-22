// Live-editable config: the surgical TOML writer must preserve the user's
// comments and only touch the target key (booleans AND integer sliders), and
// setConfigValue must validate before writing and reflect changes in
// getOsConfig() immediately. HQ_OS_CONFIG points config.js at a temp file so
// the real os.toml is untouched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-config-test-'));
const cfgPath = path.join(dir, 'os.toml');
writeFileSync(cfgPath, [
  '[agent]',
  'wit = 50',
  'depth = 50  # how thorough',
  '',
  '[agent.system]',
  'enabled = true',
  'allow_write = true',
  'allow_exec = false  # flip to true for the full shell (run_command)',
  'root_dirs = []',
  '',
].join('\n'));
process.env.HQ_OS_CONFIG = cfgPath;

let cfg;
before(async () => { cfg = await import('../os/config.js'); });
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('setTomlScalar flips a bool in place, preserving the inline comment', () => {
  const out = cfg.setTomlScalar(
    '[agent.system]\nallow_exec = false  # flip to true for the full shell (run_command)\n',
    'agent.system', 'allow_exec', 'true'
  );
  assert.match(out, /allow_exec = true {2}# flip to true for the full shell/);
});

test('setTomlScalar sets an integer, preserving the inline comment', () => {
  const out = cfg.setTomlScalar('[agent]\ndepth = 50  # how thorough\n', 'agent', 'depth', '80');
  assert.match(out, /depth = 80 {2}# how thorough/);
});

test('setTomlScalar inserts a missing key under an existing section', () => {
  const out = cfg.setTomlScalar('[agent.scout]\n', 'agent.scout', 'os_sandbox', 'false');
  const lines = out.split('\n');
  assert.equal(lines[0], '[agent.scout]');
  assert.equal(lines[1], 'os_sandbox = false');
});

test('setTomlScalar appends a missing section without disturbing the rest', () => {
  const out = cfg.setTomlScalar('[agent]\nwit = 50\n', 'voice', 'conversation_mode', 'true');
  assert.match(out, /\[voice\]\nconversation_mode = true/);
  assert.match(out, /\[agent\]\nwit = 50/); // original preserved
});

test('setConfigValue rejects a non-editable path or wrong type WITHOUT writing', () => {
  const before = readFileSync(cfgPath, 'utf8');
  assert.throws(() => cfg.setConfigValue('agent.system.root_dirs', ['x']), /not an editable/);
  assert.throws(() => cfg.setConfigValue('agent.model', 'claude-x'), /not an editable/);
  assert.throws(() => cfg.setConfigValue('agent.system.allow_exec', 'yes'), /must be a boolean/);
  assert.equal(readFileSync(cfgPath, 'utf8'), before, 'a rejected write must not touch the file');
});

test('setConfigValue validates integer sliders (whole number, within range)', () => {
  assert.throws(() => cfg.setConfigValue('agent.wit', 3.5), /whole number/);
  assert.throws(() => cfg.setConfigValue('agent.wit', 101), /between 0 and 100/);
  assert.throws(() => cfg.setConfigValue('agent.depth', -1), /between 0 and 100/);
});

test('setConfigValue sets a slider live (getOsConfig reflects it) and persists it', () => {
  cfg.setConfigValue('agent.wit', 80);
  assert.equal(cfg.getOsConfig().agent.wit, 80, 'in-memory reflects immediately (no restart)');
  assert.match(readFileSync(cfgPath, 'utf8'), /wit = 80/, 'persisted to os.toml');
  cfg.setConfigValue('agent.wit', 50); // restore
});

test('setConfigValue arms exec live (getOsConfig reflects it) and persists it', () => {
  assert.equal(cfg.getOsConfig().agent.system.allow_exec, false);
  cfg.setConfigValue('agent.system.allow_exec', true);
  assert.equal(cfg.getOsConfig().agent.system.allow_exec, true);
  assert.match(readFileSync(cfgPath, 'utf8'), /allow_exec = true/, 'persisted to os.toml');
  cfg.setConfigValue('agent.system.allow_exec', false); // restore
  assert.match(readFileSync(cfgPath, 'utf8'), /# flip to true for the full shell/, 'comment survived the round-trip');
});

test('getEditableConfig exposes the sliders and conversation_mode', () => {
  const e = cfg.getEditableConfig();
  assert.equal(typeof e.style.wit, 'number');
  assert.equal(typeof e.style.depth, 'number');
  assert.equal(typeof e.voice.conversation_mode, 'boolean');
  assert.ok('web' in e && 'system' in e);
});

// ---- the brain switch (Settings > AI, and `npm run os:setup`) ---------------
//
// These knobs are what let a lite install add an AI later without editing TOML
// by hand. They are the first STRING values in EDITABLE, and a string is the
// one type that can produce a file setTomlScalar cannot read back — hence the
// character rule.

test('setConfigValue writes string knobs quoted, and reflects them live', () => {
  cfg.setConfigValue('llm.fallback.provider', 'openai');
  assert.equal(cfg.getOsConfig().llm.fallback.provider, 'openai');
  assert.match(readFileSync(cfgPath, 'utf8'), /provider = "openai"/, 'quoted, so TOML can read it back');

  cfg.setConfigValue('llm.fallback.model', 'granite4.1:8b');
  assert.match(readFileSync(cfgPath, 'utf8'), /model = "granite4\.1:8b"/);

  cfg.setConfigValue('llm.fallback.base_url', 'http://127.0.0.1:1234/v1');
  assert.match(readFileSync(cfgPath, 'utf8'), /base_url = "http:\/\/127\.0\.0\.1:1234\/v1"/);
});

test('setConfigValue rejects string values it could not write back', () => {
  const before = readFileSync(cfgPath, 'utf8');
  assert.throws(() => cfg.setConfigValue('llm.fallback.provider', 'anthropic'), /must be one of/);
  assert.throws(() => cfg.setConfigValue('llm.prefer', 'whatever'), /must be one of/);
  assert.throws(() => cfg.setConfigValue('llm.fallback.model', 'my model'), /may only contain/);
  assert.throws(() => cfg.setConfigValue('llm.fallback.model', 'x" # nope'), /may only contain/);
  assert.throws(() => cfg.setConfigValue('llm.fallback.model', 42), /must be text/);
  assert.equal(readFileSync(cfgPath, 'utf8'), before, 'a rejected write must not touch the file');
});
