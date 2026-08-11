// Attendance record tests — the Classes tab's hand-kept register.
//
// Two things are worth pinning down: the rate maths (an excused absence must
// not read as a skipped class), and the mis-tap path — marking 'missed' queues
// an absence email, so taking that mark back has to un-queue it or a wrong
// apology sits in the outbox waiting to be approved.
//
// HQ_DB must be set BEFORE db.js is imported, hence the dynamic imports.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-att-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

const { db } = await import('../db.js');
const { markAttendance, attendanceRate } = await import('../lib/attendance.js');

after(() => {
  try { db.close(); } catch { /* ignore */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const classId = db
  .prepare(
    `INSERT INTO classes (name, days, start_time, end_time, term_start, term_end, professor_email)
     VALUES ('ATT 101', 'Mon,Wed', '09:00', '09:50', '2026-01-05', '2026-03-20', 'prof@example.edu')`
  )
  .run().lastInsertRowid;

function meeting(date) {
  return db
    .prepare(
      `INSERT INTO occurrences (source_type, source_id, date, start_time, end_time, title, attendance_status)
       VALUES ('class', ?, ?, '09:00', '09:50', 'ATT 101', 'pending')`
    )
    .run(classId, date).lastInsertRowid;
}

const statusOf = (id) =>
  db.prepare('SELECT attendance_status FROM occurrences WHERE id = ?').get(id).attendance_status;
const queuedFor = (id) =>
  db.prepare(`SELECT COUNT(*) n FROM email_log WHERE occurrence_id = ? AND status = 'queued'`).get(id).n;

// ---- rate maths ----------------------------------------------------------

test('rate counts attended against attended+missed; excused is neutral', () => {
  assert.deepEqual(attendanceRate({ attended: 8, missed: 2, excused: 0 }), { held: 10, rate: 80 });
  // The excused meeting still counts as "held", but it does not drag the rate.
  assert.deepEqual(attendanceRate({ attended: 8, missed: 2, excused: 5 }), { held: 15, rate: 80 });
});

test('nothing recorded yet reads as null, not 0% (0% would be a lie)', () => {
  assert.deepEqual(attendanceRate({}), { held: 0, rate: null });
  assert.equal(attendanceRate({ attended: 0, missed: 0, excused: 3 }).rate, null);
});

// ---- marking -------------------------------------------------------------

test('marking a class attended records it and queues no email', () => {
  const occ = meeting('2026-01-05');
  const row = markAttendance(occ, 'attended');
  assert.equal(row.attendance_status, 'attended');
  assert.equal(queuedFor(occ), 0);
});

test('marking missed queues one absence email, and only one', () => {
  const occ = meeting('2026-01-07');
  markAttendance(occ, 'missed');
  markAttendance(occ, 'missed');
  assert.equal(queuedFor(occ), 1);
});

test('taking back a missed mark cancels the queued absence email', () => {
  const occ = meeting('2026-01-12');
  markAttendance(occ, 'missed');
  assert.equal(queuedFor(occ), 1);

  markAttendance(occ, 'attended');
  assert.equal(statusOf(occ), 'attended');
  assert.equal(queuedFor(occ), 0, 'no apology left queued for a class that was attended');
  assert.equal(
    db.prepare(`SELECT status FROM email_log WHERE occurrence_id = ?`).get(occ).status,
    'cancelled'
  );
});

test('an already-sent absence email is history and survives a re-mark', () => {
  const occ = meeting('2026-01-14');
  markAttendance(occ, 'missed');
  db.prepare(`UPDATE email_log SET status = 'sent' WHERE occurrence_id = ?`).run(occ);

  markAttendance(occ, 'excused');
  assert.equal(statusOf(occ), 'excused');
  assert.equal(
    db.prepare(`SELECT status FROM email_log WHERE occurrence_id = ?`).get(occ).status,
    'sent'
  );
});

test('clearing a mark returns the meeting to pending without touching others', () => {
  const a = meeting('2026-01-19');
  const b = meeting('2026-01-21');
  markAttendance(a, 'attended');
  markAttendance(b, 'attended');
  markAttendance(a, 'pending');
  assert.equal(statusOf(a), 'pending');
  assert.equal(statusOf(b), 'attended');
});

test('a missing occurrence id is a null, not a throw', () => {
  assert.equal(markAttendance(999999, 'attended'), null);
});
