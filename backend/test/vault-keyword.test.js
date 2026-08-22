// The vault's keyword index on a Node WITHOUT FTS5.
//
// This is the bug a macOS user hit: `npm run build` died with "Failed to
// collect page data for /api/attendance/[id]", and the real cause four lines
// up was `[os] migration 003_os_vault.sql failed: no such module: fts5`. Their
// Node simply wasn't built with FTS5 (absent from 22.5–22.15 and all of 23.x),
// and one optional AI feature's schema was taking down the entire install.
//
// HQ_NO_FTS5=1 makes this runtime answer the way theirs did, so the whole
// degraded path — migrate, index, search — is exercised on machines that have
// FTS5 and could otherwise never run it. It is set BEFORE the dynamic imports
// because the probe caches (same convention as lite-mode.test.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-fts-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');
process.env.HQ_NO_FTS5 = '1';

const vaultDir = path.join(dir, 'vault');
mkdirSync(vaultDir, { recursive: true });
const note = (name, body) => {
  const abs = path.join(vaultDir, name);
  writeFileSync(abs, body);
  return abs;
};

let db, ensureKeywordIndex, keywordMode, rankedKeywordSearch, indexFile, removeNote, status, hybridSearch, fts5Available;

before(async () => {
  // Importing os/db.js RUNS the migrations — on a runtime that has just been
  // told it has no FTS5. Before the fix this line threw.
  ({ db } = await import('../os/db.js'));
  ({ ensureKeywordIndex, keywordMode, rankedKeywordSearch } = await import('../os/vault/keyword-index.js'));
  ({ indexFile, removeNote, status } = await import('../os/vault/store.js'));
  ({ hybridSearch } = await import('../os/vault/search.js'));
  ({ fts5Available } = await import('../lib/sqlite-caps.js'));
});

after(() => {
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
});

test('migrations apply on a runtime without FTS5', () => {
  const applied = db.prepare('SELECT name FROM os_migrations ORDER BY name').all().map((r) => r.name);
  assert.ok(applied.includes('003_os_vault.sql'), 'the vault migration must apply');
  assert.ok(applied.length >= 5, `expected every migration, got ${applied.join(', ')}`);
});

test('the keyword table is created as a plain table, and says so', () => {
  assert.equal(ensureKeywordIndex(), 'like');
  assert.equal(keywordMode(), 'like');
  assert.equal(rankedKeywordSearch(), false);
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'os_vault_fts'").get();
  assert.ok(ddl, 'os_vault_fts must exist either way');
  assert.doesNotMatch(ddl.sql, /fts5/i);
});

test('indexing and keyword search still work (substring, ranked by hits)', async () => {
  indexFile(vaultDir, note('Recon Checklist.md', '# Recon\nEnumerate subdomains before scanning.'));
  indexFile(vaultDir, note('Groceries.md', '# Groceries\nMilk, eggs, subdomains of nothing.'));

  const hits = await hybridSearch('recon subdomains');
  assert.ok(hits.length >= 1, 'search must return something with no FTS5 and no vectors');
  // Recon matches in both title and body; Groceries only in the body.
  assert.equal(hits[0].path, 'Recon Checklist.md');
  // The snippet windows the FIRST query word that appears, marked with the
  // same guillemets the FTS5 snippet() call asks for.
  assert.match(hits[0].snippet, /»Recon«/, 'the snippet marks the match like FTS5 snippet() does');

  assert.equal(status().keywords, 'like');
  assert.equal(status().notes, 2);
});

test('LIKE wildcards in a query are literal, not operators', async () => {
  indexFile(vaultDir, note('Progress.md', '# Progress\nThe migration is 50% done.'));
  // Three notes are indexed by now. A bare % is a search for the CHARACTER,
  // so it may only match the one note that contains one — not all of them,
  // which is what an unescaped LIKE pattern would have done.
  const wild = await hybridSearch('%');
  assert.equal(wild.length, 1, 'a bare % must not match every note');
  assert.equal(wild[0].path, 'Progress.md');
  const real = await hybridSearch('50%');
  assert.equal(real.length, 1);
  assert.equal(real[0].path, 'Progress.md');
});

test('removing a note clears its keyword rows', async () => {
  removeNote('Groceries.md');
  const left = db.prepare("SELECT COUNT(*) c FROM os_vault_fts WHERE path = 'Groceries.md'").get().c;
  assert.equal(left, 0);
});

test('the probe itself agrees with what this Node actually does', () => {
  // Everything above runs under the forced answer; this checks the real one,
  // so a Node that gains or loses FTS5 can never be mis-detected. A fresh
  // connection is required — the probe caches per connection.
  delete process.env.HQ_NO_FTS5;
  const mem = new DatabaseSync(':memory:');
  try {
    let real = false;
    try {
      mem.exec('CREATE VIRTUAL TABLE t USING fts5(a)');
      real = true;
    } catch { real = false; }
    assert.equal(fts5Available(new DatabaseSync(':memory:')), real);
  } finally {
    mem.close();
    process.env.HQ_NO_FTS5 = '1';
  }
});

test('a Node that gains FTS5 upgrades the index on the next reindex', () => {
  // The upgrade only happens across a restart — the probe caches per
  // connection, because a running Node cannot grow an FTS5 module. So this
  // runs a CHILD process without HQ_NO_FTS5 against the very database the
  // tests above built without FTS5, which is exactly the shape of the real
  // case: index on Node 23, then install Node 24.
  const probe = new DatabaseSync(':memory:');
  let hostHasFts5 = true;
  try { probe.exec('CREATE VIRTUAL TABLE t USING fts5(a)'); } catch { hostHasFts5 = false; }
  probe.close();
  if (!hostHasFts5) return; // this machine can't play the "after" role

  const url = (rel) => pathToFileURL(path.resolve(import.meta.dirname, rel)).href;
  const script = `
    const { getOsConfig } = await import(${JSON.stringify(url('../os/config.js'))});
    getOsConfig().vault.path = ${JSON.stringify(vaultDir)};
    const { rescan } = await import(${JSON.stringify(url('../os/vault/index.js'))});
    await rescan();
    const { db } = await import(${JSON.stringify(url('../os/db.js'))});
    const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'os_vault_fts'").get().sql;
    const rows = db.prepare('SELECT COUNT(*) c FROM os_vault_fts').get().c;
    console.log(JSON.stringify({ ddl, rows }));
  `;
  const env = { ...process.env, HQ_DB: process.env.HQ_DB };
  delete env.HQ_NO_FTS5; // the "after" machine
  const r = spawnSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    encoding: 'utf8', env,
  });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.match(out.ddl, /fts5/i, 'the keyword table must be rebuilt as FTS5');
  assert.ok(out.rows >= 2, `the rebuilt index must be refilled, got ${out.rows} rows`);

  // And the vault still searches — through MATCH this time, in that process.
  // ("recon" rather than "subdomains": the rescan re-indexed every file still
  // on disk, which includes the note the removeNote test deleted from the DB,
  // and both of those contain "subdomains".)
  const check = spawnSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', `
    const { getOsConfig } = await import(${JSON.stringify(url('../os/config.js'))});
    getOsConfig().vault.path = ${JSON.stringify(vaultDir)};
    const { hybridSearch } = await import(${JSON.stringify(url('../os/vault/search.js'))});
    console.log(JSON.stringify((await hybridSearch('recon')).map((h) => h.path)));
  `], { encoding: 'utf8', env });
  assert.equal(check.status, 0, `search child failed: ${check.stderr}`);
  assert.deepEqual(JSON.parse(check.stdout.trim().split('\n').pop()), ['Recon Checklist.md']);
});
