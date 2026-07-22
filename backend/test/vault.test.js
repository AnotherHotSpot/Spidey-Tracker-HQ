// Vault bridge: parsing, chunking, and — most importantly — the write guards.
// (Indexing/search against a live fixture vault runs in the Phase 4
// acceptance script; these are the pure/DB-only parts.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-vault-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');
const vaultDir = path.join(dir, 'vault');
mkdirSync(path.join(vaultDir, 'HQ'), { recursive: true });

let db, parseNote, chunkNote, previewWrite, applyWrite, VaultWriteError, setVault;

before(async () => {
  ({ db } = await import('../os/db.js'));
  ({ parseNote, chunkNote } = await import('../os/vault/parse.js'));
  ({ previewWrite, applyWrite, VaultWriteError } = await import('../os/vault/writer.js'));
  const { getOsConfig } = await import('../os/config.js');
  getOsConfig().vault.path = vaultDir; // point the loaded config at the fixture
});

after(() => {
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* locks */ }
});

// --- parsing -----------------------------------------------------------------

test('parseNote: frontmatter, wikilinks (alias/heading forms), tags', () => {
  const raw = [
    '---', 'title: Bug Bounty Bingo', 'tags: [security, games]', '---', '',
    'Play with [[Recon Checklist]] and [[HackerOne|the platform]].',
    'See [[Targets#High value]] too. #bounty #infosec/web', '',
    '```', 'not a #tag in code', '```',
  ].join('\n');
  const n = parseNote(raw, 'Projects/Bug Bounty Bingo.md');
  assert.equal(n.title, 'Bug Bounty Bingo');
  assert.deepEqual(n.links.sort(), ['HackerOne', 'Recon Checklist', 'Targets']);
  assert.ok(n.tags.includes('security') && n.tags.includes('bounty') && n.tags.includes('infosec/web'));
  assert.ok(!n.tags.includes('tag'));
});

test('parseNote survives broken YAML', () => {
  const n = parseNote('---\n: :\nbroken\n---\nBody text.', 'x.md');
  assert.equal(n.title, 'x');
  assert.ok(n.body.includes('Body') || n.body.includes('broken')); // indexed either way
});

test('chunkNote splits by heading and prefixes the title', () => {
  const body = '# One\nalpha\n\n# Two\nbeta gamma';
  const chunks = chunkNote(body, 'My Note');
  assert.equal(chunks.length, 2);
  assert.match(chunks[0].text, /^My Note — One\n/);
  assert.equal(chunks[1].heading, 'Two');
});

// --- write guards ---------------------------------------------------------------

test('writes outside HQ/ are refused', () => {
  assert.throws(() => previewWrite({ relPath: 'Personal/diary.md', content: 'x' }), VaultWriteError);
  assert.throws(() => previewWrite({ relPath: '../escape.md', content: 'x' }), VaultWriteError);
  assert.throws(() => previewWrite({ relPath: 'HQ/../Personal/diary.md', content: 'x' }), VaultWriteError);
  assert.throws(() => previewWrite({ relPath: 'HQ/notmd.txt', content: 'x' }), VaultWriteError);
});

test('create + append + provenance ledger', () => {
  const rel = 'HQ/Captures/test-note.md';
  const p1 = previewWrite({ relPath: rel, content: 'hello\n' });
  assert.equal(p1.action, 'create');
  assert.match(p1.diff, /^\+ hello/m);

  applyWrite({ relPath: rel, content: 'hello\n' });
  assert.equal(readFileSync(path.join(vaultDir, rel), 'utf8'), 'hello\n');

  applyWrite({ relPath: rel, content: 'more\n', mode: 'append' });
  assert.match(readFileSync(path.join(vaultDir, rel), 'utf8'), /hello\nmore\n$/);
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM os_vault_writes WHERE path = ?`).get(rel).c, 2);
});

test('never overwrite a file HQ did not create', () => {
  const foreign = 'HQ/foreign.md'; // right folder, wrong author
  writeFileSync(path.join(vaultDir, foreign), 'the user wrote this\n');
  assert.throws(
    () => previewWrite({ relPath: foreign, content: 'clobber' }),
    /did not create/
  );
  // append to a foreign file is allowed per "create and append" — but only in HQ/
  const p = previewWrite({ relPath: foreign, content: 'appended', mode: 'append' });
  assert.equal(p.action, 'append');
});

test('outside edits to an HQ-created file block overwrites', () => {
  const rel = 'HQ/Daily/2026-01-01.md';
  applyWrite({ relPath: rel, content: 'v1\n' });
  writeFileSync(path.join(vaultDir, rel), 'v1\nuser edited this\n'); // user touches it
  assert.throws(
    () => previewWrite({ relPath: rel, content: 'v2\n' }),
    /edited outside HQ/
  );
});

test('HQ never deletes: no delete surface exists', async () => {
  const writer = await import('../os/vault/writer.js');
  assert.ok(!Object.keys(writer).some((k) => /delete|remove|unlink/i.test(k)));
  assert.ok(existsSync(path.join(vaultDir, 'HQ/Captures/test-note.md')));
});
