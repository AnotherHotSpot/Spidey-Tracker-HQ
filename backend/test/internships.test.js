// Internship board: the 25-target seed, the applied toggle (with timestamp and
// os_event), and the all-done rollup the confetti moment hangs off. Scratch DB.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-internships-test-'));
process.env.HQ_DB = path.join(dir, 'internships.db');

let I, db;
before(async () => {
  I = await import('../lib/internships.js');
  ({ db } = await import('../db.js'));
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('a fresh DB seeds the full 25-company board exactly once', () => {
  const { internships, total, appliedCount } = I.listInternships();
  assert.equal(total, 25);
  assert.equal(appliedCount, 0);
  assert.equal(internships.length, 25);
  // seed is idempotent — a second read must not double it
  assert.equal(I.listInternships().total, 25);
  // every row is actionable: a checkbox needs a place to apply
  for (const r of internships) {
    assert.match(r.url, /^https:\/\//, `${r.company} has an apply link`);
    assert.match(r.tier, /^[SAB]$/);
    assert.match(r.fit, /^[SABC]$/);
  }
});

test('setApplied stamps applied_at, emits the event, and rolls up the count', () => {
  const first = I.listInternships().internships[0];
  const out = I.setApplied(first.id, true);
  assert.equal(out.appliedCount, 1);
  const row = out.internships.find((r) => r.id === first.id);
  assert.equal(row.applied, true);
  assert.ok(row.applied_at, 'applied_at is stamped');
  const ev = db
    .prepare("SELECT * FROM os_events WHERE kind = 'internship.applied' ORDER BY id DESC")
    .get();
  assert.ok(ev, 'applying emits an os_event');

  // unchecking (misclick) clears the stamp and the count
  const undone = I.setApplied(first.id, false);
  assert.equal(undone.appliedCount, 0);
  assert.equal(undone.internships.find((r) => r.id === first.id).applied_at, null);
});

test('checking everything off reaches the all-done state', () => {
  let out;
  for (const r of I.listInternships().internships) out = I.setApplied(r.id, true);
  assert.equal(out.appliedCount, out.total, 'all 25 applied');
});

test('setApplied on an unknown id says so instead of inventing a row', () => {
  assert.equal(I.setApplied(99999, true), null);
});
