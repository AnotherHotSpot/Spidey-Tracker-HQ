// Class schedule validation + occurrence generation.
//
// The theme: a class used to save perfectly and produce ZERO meetings — no
// days, an inverted term, a day code the generator doesn't recognise — with
// nothing anywhere saying so. The card just showed an empty attendance record,
// which reads as a broken app rather than a bad schedule.
//
// Convention (see scoring.test.js / os.test.js): HQ_DB must point at a scratch
// file BEFORE anything imports db.js.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-classes-'));
process.env.HQ_DB = path.join(dir, 'classes.db');

let db, generateForClass, validateClass, normalize;

before(async () => {
  ({ db } = await import('../db.js'));
  ({ generateForClass } = await import('../lib/occurrences.js'));
  // Dependency-free on purpose, so it imports under plain node --test.
  ({ validateClass, normalize } = await import('../../app/api/classes/_normalize.js'));
});

beforeEach(() => {
  db.exec("DELETE FROM occurrences WHERE source_type = 'class'");
  db.exec('DELETE FROM classes');
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

function mkClass(over = {}) {
  const c = {
    name: 'TEST', days: 'Mon,Wed', start_time: '10:00', end_time: '11:15',
    term_start: '2026-09-01', term_end: '2026-09-30', ...over,
  };
  const cols = Object.keys(c);
  return db
    .prepare(`INSERT INTO classes (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => c[k])).lastInsertRowid;
}

// ---- validation ----------------------------------------------------------

test('a normal schedule validates', () => {
  assert.equal(validateClass({ name: 'X', days: 'Mon,Wed', start_time: '10:00', end_time: '11:15', term_start: '2026-09-01', term_end: '2026-12-01' }), null);
});

test('a term that ends before it starts is rejected', () => {
  assert.match(
    validateClass({ term_start: '2026-12-01', term_end: '2026-09-01' }),
    /term end .* is before term start/
  );
});

test('an end time at or before the start time is rejected', () => {
  assert.match(validateClass({ start_time: '15:00', end_time: '09:00' }), /not after start time/);
  assert.match(validateClass({ start_time: '09:00', end_time: '09:00' }), /not after start time/);
});

test('unknown day codes are rejected and the message lists the real ones', () => {
  // 'Monday' instead of 'Mon' silently produced a class with no meetings.
  const e = validateClass({ days: 'Monday,Friday' });
  assert.match(e, /unknown meeting days Monday, Friday/);
  assert.match(e, /Mon, Tue, Wed, Thu, Fri, Sat, Sun/);
});

test('days may be an array as well as a comma string', () => {
  assert.equal(validateClass({ days: ['Mon', 'Fri'] }), null);
  assert.match(validateClass({ days: ['Mon', 'Funday'] }), /unknown meeting day Funday/);
});

test('email_mode and attendance_recipient are checked', () => {
  assert.match(validateClass({ email_mode: 'instant' }), /email_mode must be one of/);
  assert.match(validateClass({ attendance_recipient: 'dean' }), /attendance_recipient must be one of/);
});

test('a half-specified schedule is allowed — you can fill it in later', () => {
  assert.equal(validateClass({ name: 'X' }), null);
  assert.equal(validateClass({ term_start: '2026-09-01' }), null);
  assert.equal(validateClass({ start_time: '10:00' }), null);
});

test('normalize coerces the form strings the columns expect as numbers', () => {
  // The grace field is a number input, which hands back a string.
  assert.equal(normalize({ grace_minutes: '90' }).grace_minutes, 90);
  assert.equal(normalize({ active: '0' }).active, 0);
  assert.equal(normalize({ active: 1 }).active, 1);
  assert.equal(normalize({ days: ['Mon', 'Wed'] }).days, 'Mon,Wed');
});

// ---- generation ----------------------------------------------------------

test('generateForClass returns how many meetings it made', () => {
  // September 2026: Mondays 7/14/21/28, Wednesdays 2/9/16/23/30 = 9.
  const id = mkClass();
  assert.equal(generateForClass(id), 9);
  const rows = db.prepare("SELECT COUNT(*) c FROM occurrences WHERE source_type='class' AND source_id=?").get(id);
  assert.equal(rows.c, 9);
});

test('a schedule with no meeting days generates nothing, and says zero', () => {
  // Legal — a self-paced class — but the caller has to be able to TELL, so the
  // card can explain the empty record instead of looking broken.
  assert.equal(generateForClass(mkClass({ days: null })), 0);
});

test('an inverted term generates nothing rather than looping', () => {
  assert.equal(generateForClass(mkClass({ term_start: '2026-12-01', term_end: '2026-09-01' })), 0);
});

test('unrecognised day codes generate nothing', () => {
  assert.equal(generateForClass(mkClass({ days: 'Monday,Friday' })), 0);
});

test('regenerating is idempotent — the same term does not duplicate meetings', () => {
  const id = mkClass();
  assert.equal(generateForClass(id), 9);
  assert.equal(generateForClass(id), 9);
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM occurrences WHERE source_type='class' AND source_id=?").get(id).c,
    9
  );
});

test('changing the meeting days prunes the meetings that no longer apply', () => {
  const id = mkClass();
  generateForClass(id);
  db.prepare("UPDATE classes SET days = 'Mon' WHERE id = ?").run(id);
  assert.equal(generateForClass(id), 4); // Mondays only
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM occurrences WHERE source_type='class' AND source_id=?").get(id).c,
    4
  );
});

test('a recorded meeting survives a schedule change even if it is pruned', () => {
  // Attendance you actually took is history — rewriting the schedule must
  // never erase it. Only 'upcoming' rows are pruned.
  const id = mkClass();
  generateForClass(id);
  const wed = db
    .prepare("SELECT id FROM occurrences WHERE source_type='class' AND source_id=? AND date='2026-09-02'")
    .get(id);
  db.prepare("UPDATE occurrences SET attendance_status='attended' WHERE id=?").run(wed.id);

  db.prepare("UPDATE classes SET days = 'Mon' WHERE id = ?").run(id);
  generateForClass(id);

  const kept = db.prepare('SELECT attendance_status FROM occurrences WHERE id = ?').get(wed.id);
  assert.equal(kept?.attendance_status, 'attended', 'a Wednesday you attended must not vanish');
});

test('a term shorter than one cycle still generates the days it contains', () => {
  // Mon 2026-09-07 only.
  assert.equal(generateForClass(mkClass({ term_start: '2026-09-07', term_end: '2026-09-08' })), 1);
});
