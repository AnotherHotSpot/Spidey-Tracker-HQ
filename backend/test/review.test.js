// Weekly Review aggregation.
//
// Two bugs shipped here and both are the same shape — a number that looks
// authoritative and quietly counts the wrong things:
//
//  1. `tasks.completed_at` is written with `toISOString()` (UTC) while every
//     date the app reasons about is LOCAL, so `substr(completed_at,1,10)`
//     bucketed an evening completion into the following day.
//  2. The attendance rate counted EVERY occurrence, so a missed dentist
//     appointment dragged down what the card presents as class attendance.
//
// Convention (see scoring.test.js / os.test.js): HQ_DB must point at a scratch
// file BEFORE anything imports db.js.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-review-'));
process.env.HQ_DB = path.join(dir, 'review.db');

let db, dates;

before(async () => {
  ({ db } = await import('../db.js'));
  dates = await import('../lib/dates.js');
});

beforeEach(() => {
  db.exec('DELETE FROM tasks');
  db.exec('DELETE FROM occurrences');
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

// ---- the local-day / UTC-instant boundary --------------------------------

test('localDayRangeUtc spans a whole local day', () => {
  const { fromIso, toIso } = dates.localDayRangeUtc('2026-08-09');
  // Whatever the offset, the bounds are the local midnights either side.
  assert.equal(new Date(fromIso).getFullYear(), 2026);
  assert.equal(new Date(fromIso).getMonth(), 7);
  assert.equal(new Date(fromIso).getDate(), 9);
  assert.equal(new Date(fromIso).getHours(), 0);
  assert.equal(new Date(toIso).getDate(), 10);
  assert.equal(new Date(toIso).getHours(), 0);
});

test('localDayRangeUtc covers a multi-day window inclusively', () => {
  const { fromIso, toIso } = dates.localDayRangeUtc('2026-08-03', '2026-08-09');
  assert.equal(new Date(fromIso).getDate(), 3);
  assert.equal(new Date(toIso).getDate(), 10, 'half-open: midnight after the last day');
});

test('a task completed late in the evening counts on that LOCAL day', () => {
  // The bug: at a negative UTC offset, 21:00 local on the 9th is stored as
  // 01:00Z on the 10th, and substr(completed_at,1,10) read it as the 10th.
  const evening = new Date(2026, 7, 9, 21, 30); // local 9 Aug, 21:30
  db.prepare("INSERT INTO tasks (title, status, completed_at) VALUES (?, 'done', ?)")
    .run('Evening task', evening.toISOString());

  const { fromIso, toIso } = dates.localDayRangeUtc('2026-08-09', '2026-08-09');
  const n = db
    .prepare("SELECT COUNT(*) n FROM tasks WHERE status='done' AND completed_at >= ? AND completed_at < ?")
    .get(fromIso, toIso).n;
  assert.equal(n, 1, 'the evening completion belongs to the day it happened');

  const nextDay = dates.localDayRangeUtc('2026-08-10', '2026-08-10');
  const spill = db
    .prepare("SELECT COUNT(*) n FROM tasks WHERE status='done' AND completed_at >= ? AND completed_at < ?")
    .get(nextDay.fromIso, nextDay.toIso).n;
  assert.equal(spill, 0, 'and must not also appear on the next one');
});

test('a task completed just after local midnight belongs to the new day', () => {
  const justAfter = new Date(2026, 7, 10, 0, 5); // local 10 Aug, 00:05
  db.prepare("INSERT INTO tasks (title, status, completed_at) VALUES (?, 'done', ?)")
    .run('Midnight task', justAfter.toISOString());

  const ninth = dates.localDayRangeUtc('2026-08-09', '2026-08-09');
  const tenth = dates.localDayRangeUtc('2026-08-10', '2026-08-10');
  const count = (r) =>
    db.prepare("SELECT COUNT(*) n FROM tasks WHERE status='done' AND completed_at >= ? AND completed_at < ?")
      .get(r.fromIso, r.toIso).n;
  assert.equal(count(ninth), 0);
  assert.equal(count(tenth), 1);
});

// ---- attendance scoping --------------------------------------------------

test('the attendance rate counts classes only, not appointments', () => {
  const occ = (sourceType, status, date = '2026-08-05') =>
    db.prepare(
      `INSERT INTO occurrences (source_type, source_id, date, title, attendance_status)
       VALUES (?, 1, ?, 'x', ?)`
    ).run(sourceType, date, status);

  occ('class', 'attended', '2026-08-03');
  occ('class', 'attended', '2026-08-04');
  occ('event', 'missed', '2026-08-05'); // a skipped dentist appointment

  const tally = (sourceType) => {
    const rows = db
      .prepare(
        `SELECT attendance_status s, COUNT(*) n FROM occurrences
          WHERE source_type = ? AND date BETWEEN ? AND ? GROUP BY attendance_status`
      )
      .all(sourceType, '2026-08-01', '2026-08-09');
    const c = Object.fromEntries(rows.map((r) => [r.s, r.n]));
    const attended = c.attended || 0;
    const missed = c.missed || 0;
    return { attended, missed, rate: attended + missed ? Math.round((attended / (attended + missed)) * 100) : null };
  };

  assert.equal(tally('class').rate, 100, 'two of two classes attended');
  assert.equal(tally('event').missed, 1, 'the appointment is still reported, separately');
});

test('a period with nothing decided reports no rate rather than 0%', () => {
  db.prepare(
    `INSERT INTO occurrences (source_type, source_id, date, title, attendance_status)
     VALUES ('class', 1, '2026-08-05', 'x', 'upcoming')`
  ).run();
  const rows = db
    .prepare(
      `SELECT attendance_status s, COUNT(*) n FROM occurrences
        WHERE source_type = 'class' AND date BETWEEN ? AND ? GROUP BY attendance_status`
    )
    .all('2026-08-01', '2026-08-09');
  const c = Object.fromEntries(rows.map((r) => [r.s, r.n]));
  const decided = (c.attended || 0) + (c.missed || 0);
  assert.equal(decided ? 1 : null, null, '0% would be a lie about an unstarted week');
});
