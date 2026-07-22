// Host/system tools (system-tools.js): path confinement is the load-bearing
// safety check, so it gets hammered here. Same temp-DB convention as os.test.js
// (system-tools -> config -> events -> db). Config flags are toggled per test
// and restored in finally so ordering can't leak state.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-sys-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

let SYSTEM_TOOLS, _test, getOsConfig, tool;
const byName = (n) => SYSTEM_TOOLS.find((t) => t.name === n);

before(async () => {
  await import('../os/db.js'); // migrations on import
  ({ SYSTEM_TOOLS, _test } = await import('../os/agent/system-tools.js'));
  ({ getOsConfig } = await import('../os/config.js'));
  tool = getOsConfig().agent.system;
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

// Run body with system config overridden, then restore.
function withSys(over, fn) {
  const keys = Object.keys(over);
  const saved = Object.fromEntries(keys.map((k) => [k, tool[k]]));
  Object.assign(tool, over);
  try { return fn(); } finally { Object.assign(tool, saved); }
}

test('expandHome resolves ~ to the home folder', () => {
  assert.equal(_test.expandHome('~'), homedir());
  assert.equal(_test.expandHome(path.join('~', 'x')), path.join(homedir(), 'x'));
  assert.equal(_test.expandHome('C:/plain'), 'C:/plain');
});

test('safePath confines to roots and rejects escapes', () => {
  withSys({ root_dirs: [dir] }, () => {
    const inside = _test.safePath(path.join(dir, 'sub', 'a.txt')); // new file, parent will be created
    assert.ok(inside.startsWith(path.resolve(dir)));
    // parent-traversal out of the root
    assert.throws(() => _test.safePath(path.join(dir, '..', '..', 'escape.txt')), /outside the allowed roots/);
    // absolute system path outside the root
    const outside = process.platform === 'win32' ? 'C:\\Windows\\System32' : '/etc';
    assert.throws(() => _test.safePath(outside), /outside the allowed roots/);
    // mustExist guard
    assert.throws(() => _test.safePath(path.join(dir, 'nope.txt'), { mustExist: true }), /No such path/);
  });
});

test('roots() defaults to home when config is empty', () => {
  withSys({ root_dirs: [] }, () => {
    assert.deepEqual(_test.roots(), [path.resolve(homedir())]);
  });
});

test('every system tool is classified read | write | exec', () => {
  assert.ok(SYSTEM_TOOLS.length >= 5);
  for (const t of SYSTEM_TOOLS) {
    assert.equal(t.access, 'system', `${t.name} access`);
    assert.ok(['read', 'write', 'exec'].includes(t.systemKind), `${t.name} systemKind`);
    assert.equal(t.input_schema.additionalProperties, false, `${t.name} strict schema`);
    if (t.systemKind !== 'read') assert.equal(typeof t.summarize, 'function', `${t.name} needs a confirm summary`);
  }
});

test('there is deliberately NO delete/remove tool', () => {
  assert.equal(SYSTEM_TOOLS.some((t) => /delete|remove|\brm\b|unlink|destroy/i.test(t.name)), false);
});

test('write/exec tools refuse when their allow flag is off (defense in depth past the gate)', () => {
  withSys({ root_dirs: [dir], allow_write: false, allow_exec: false }, () => {
    assert.match(byName('write_file').run({ path: path.join(dir, 'x.txt'), content: 'x' }).error, /allow_write/);
    assert.match(byName('move_file').run({ from: path.join(dir, 'x'), to: path.join(dir, 'y') }).error, /allow_write/);
    assert.match(byName('run_command').run({ command: 'echo hi' }).error, /allow_exec/);
  });
});

test('file round-trip within roots: create -> read -> move', () => {
  withSys({ root_dirs: [dir], allow_write: true }, () => {
    const p = path.join(dir, 'note.txt');
    assert.equal(byName('write_file').run({ path: p, content: 'hello jarvis' }).ok, true);
    // create refuses to clobber; overwrite keeps a backup
    assert.match(byName('write_file').run({ path: p, content: 'again' }).error, /already exists/);
    assert.ok(byName('write_file').run({ path: p, content: 'v2', mode: 'overwrite' }).backup);
    assert.equal(byName('read_file').run({ path: p }).content, 'v2');
    const to = path.join(dir, 'moved.txt');
    assert.equal(byName('move_file').run({ from: p, to }).ok, true);
    assert.equal(existsSync(to), true);
    assert.equal(existsSync(p), false);
    assert.ok(byName('list_dir').run({ path: dir }).entries.some((e) => e.name === 'moved.txt'));
  });
});

test('write_file cannot escape the roots even with allow_write on', () => {
  withSys({ root_dirs: [dir], allow_write: true }, () => {
    const outside = process.platform === 'win32' ? 'C:\\Windows\\hq-pwn.txt' : '/tmp/hq-pwn-escape.txt';
    assert.throws(() => byName('write_file').run({ path: outside, content: 'x' }), /outside the allowed roots/);
  });
});

test('run_command executes and captures output when allow_exec is on', () => {
  withSys({ root_dirs: [dir], allow_exec: true }, () => {
    const out = byName('run_command').run({ command: 'echo hq-ok', cwd: dir });
    assert.match(out.stdout, /hq-ok/);
    assert.equal(out.exit, 0);
  });
});

test('system_info reads without touching the filesystem', () => {
  const info = byName('system_info').run({});
  assert.equal(typeof info.platform, 'string');
  assert.ok(info.cpus >= 1);
  assert.equal(info.home, homedir());
});
