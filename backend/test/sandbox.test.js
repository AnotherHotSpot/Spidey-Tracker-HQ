// Phase 5 — OS-level isolation of the Scout. Unit tests for the grant/env
// builder, plus an INTEGRATION test that spawns a real `node --permission` child
// with the production grant set and proves the OS actually confines it (the
// user's data unreadable, writes/ spawns denied, own code still readable).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  scoutSandboxGrants, buildScoutNodeOptions, scoutSandboxEnv, describeScoutSandbox,
} from '../os/agent/sandbox.js';

// ---- unit ------------------------------------------------------------------

test('grants cover the CLI code + auth but exclude the repo root (data/vault stay unreadable)', () => {
  const g = scoutSandboxGrants({ repoRoot: '/hq', home: '/home/u', nodeDir: '/usr/lib/node', tmpDir: '/tmp' });
  const joined = g.join(' ');
  assert.match(joined, /--allow-fs-read=\/hq\/node_modules/); // its own code
  assert.match(joined, /--allow-fs-read=\/home\/u\/\.claude/); // the Claude login (auth)
  // The repo ROOT is never granted — data/hq.db is a sibling of node_modules,
  // so excluding the root keeps the user's life data unreadable to the Scout.
  assert.ok(!g.includes('--allow-fs-read=/hq'), 'repo root must not be granted');
  // Writes are temp-only — nowhere in home or the repo.
  assert.deepEqual(g.filter((f) => f.startsWith('--allow-fs-write=')), ['--allow-fs-write=/tmp']);
});

test('buildScoutNodeOptions turns on --permission and preserves any existing NODE_OPTIONS', () => {
  const s = buildScoutNodeOptions(
    { repoRoot: '/hq', home: '/h', nodeDir: '/n', tmpDir: '/t' },
    '--max-old-space-size=256'
  );
  assert.ok(s.startsWith('--permission '), 'permission model must be enabled first');
  assert.match(s, /--max-old-space-size=256$/, 'caller NODE_OPTIONS preserved');
});

test('scoutSandboxEnv is a no-op when disabled and injects NODE_OPTIONS when enabled', () => {
  const base = { FOO: '1' };
  assert.equal(scoutSandboxEnv(base, { enabled: false, repoRoot: '/hq' }), base); // same ref, untouched
  const on = scoutSandboxEnv(base, { enabled: true, repoRoot: '/hq' });
  assert.notEqual(on, base);
  assert.equal(on.FOO, '1');            // base env preserved
  assert.match(on.NODE_OPTIONS, /--permission/);
});

test('paths with spaces are quoted so NODE_OPTIONS parses them as one token', () => {
  const g = scoutSandboxGrants({ repoRoot: '/hq', home: '/h', nodeDir: 'C:/Program Files/nodejs', tmpDir: '/t' });
  assert.ok(g.includes('--allow-fs-read="C:/Program Files/nodejs"'));
});

test('describeScoutSandbox reflects state', () => {
  assert.match(describeScoutSandbox(true), /ON/);
  assert.match(describeScoutSandbox(false), /off/);
});

// ---- integration: the real OS boundary -------------------------------------

test('a node --permission child built from the Scout grants is actually confined', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hq-sandbox-test-'));
  const writable = mkdtempSync(path.join(tmpdir(), 'hq-sandbox-tmp-'));
  try {
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'marker.txt'), 'code'); // granted (own code)
    writeFileSync(path.join(dir, 'secret.txt'), 'user secret');          // sibling of node_modules → stands in for data/hq.db

    const NODE_OPTIONS = buildScoutNodeOptions({
      repoRoot: dir,
      home: path.join(dir, 'home'),
      nodeDir: path.dirname(process.execPath), // real: the child must load its own runtime
      tmpDir: writable,
    });

    // Runs INSIDE the sandboxed child; reports what the permission model allows.
    const code = `
      const fs=require('node:fs'), cp=require('node:child_process'), o={};
      const t=(k,f)=>{try{f();o[k]='ALLOWED';}catch(e){o[k]='DENIED:'+(e.code||e.message);}};
      t('secret', ()=>fs.readFileSync(process.env.SECRET));
      t('code',   ()=>fs.readFileSync(process.env.MARKER));
      t('spawn',  ()=>{const r=cp.spawnSync('node',['-v']); if(r.error) throw r.error;});
      t('write',  ()=>fs.writeFileSync(process.env.SECRET+'.x','y'));
      process.stdout.write(JSON.stringify(o));`;

    const r = spawnSync(process.execPath, ['-e', code], {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_OPTIONS, // overrides any inherited value
        SECRET: path.join(dir, 'secret.txt'),
        MARKER: path.join(dir, 'node_modules', 'marker.txt'),
      },
    });

    assert.ok(r.stdout, `child produced no output (status=${r.status}) stderr=${(r.stderr || '').slice(0, 300)}`);
    const out = JSON.parse(r.stdout);
    assert.match(out.secret, /DENIED/, 'the user\'s data must be unreadable to the Scout');
    assert.equal(out.code, 'ALLOWED', 'the Scout must still read its own code to run');
    assert.match(out.spawn, /DENIED/, 'process spawn (an exfil vector) must be denied');
    assert.match(out.write, /DENIED/, 'writes outside the temp dir must be denied');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(writable, { recursive: true, force: true });
  }
});
