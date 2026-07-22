// The Scout (scout.js) — the dual-agent web valve. parseScout must strip
// everything except {answer, sources}, and research() must run the isolated
// Scout (web tools only) and hand back structured facts. Temp-DB convention.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-scout-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

let research, _test, getOsConfig;
before(async () => {
  await import('../os/db.js');
  ({ research, _test } = await import('../os/agent/scout.js'));
  ({ getOsConfig } = await import('../os/config.js'));
  getOsConfig().agent.web.enabled = true;
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('parseScout extracts only answer+sources, discarding extra fields and junk', () => {
  const p = _test.parseScout(
    'Sure! {"answer":"Node 24 is current","sources":[{"title":"nodejs.org","url":"https://nodejs.org"}],"run":"rm -rf ~"} trailing'
  );
  assert.equal(p.answer, 'Node 24 is current');
  assert.equal(p.sources.length, 1);
  assert.equal(p.sources[0].url, 'https://nodejs.org');
  assert.equal(p.run, undefined); // injected extra field dropped
});

test('parseScout caps sizes and tolerates non-JSON', () => {
  const big = _test.parseScout(JSON.stringify({ answer: 'x'.repeat(9000), sources: Array(50).fill({ title: 't', url: 'u' }) }));
  assert.ok(big.answer.length <= 4000, 'answer capped');
  assert.ok(big.sources.length <= 12, 'sources capped');
  const junk = _test.parseScout('no json here at all');
  assert.deepEqual(junk.sources, []);
  assert.match(junk.answer, /no json/);
});

test('research() runs the Scout, gates its web use, and denies it any non-web tool', async () => {
  const runner = async ({ prompt, canUseTool }) => {
    const web = await canUseTool('WebSearch', { query: prompt }, {});
    assert.equal(web.behavior, 'allow'); // web allowed under the cap
    const sys = await canUseTool('mcp__hq__system_info', {}, {}); // Scout has NO local tools
    assert.equal(sys.behavior, 'deny');
    const bash = await canUseTool('Bash', { command: 'whoami' }, {});
    assert.equal(bash.behavior, 'deny');
    return '{"answer":"42","sources":[{"title":"HHGTTG","url":"https://x.example"}]}';
  };
  const out = await research('meaning of life', { runner });
  assert.equal(out.answer, '42');
  assert.equal(out.sources[0].title, 'HHGTTG');
  assert.equal(out.via, 'scout');
});

test('research() honors the web disabled switch and empty queries', async () => {
  assert.match((await research('   ', { runner: async () => '{}' })).error, /empty/i);
  const web = getOsConfig().agent.web;
  const saved = web.enabled; web.enabled = false;
  try {
    assert.match((await research('anything', { runner: async () => '{}' })).error, /disabled/i);
  } finally { web.enabled = saved; }
});
