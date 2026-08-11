// Turns a class's term + days-of-week into concrete occurrence rows, and keeps
// event (appointment) occurrences in sync. Preserves recorded attendance
// (pending/attended/missed/excused) — only 'upcoming' rows are ever rewritten
// or pruned.
import { db } from '../db.js';
import { addDays, weekdayCode } from './dates.js';

/**
 * Regenerate all occurrences for a class across its term.
 * Returns the number of meetings the schedule yields, so callers can tell the
 * user when a class saved fine and produced NOTHING (no days picked, a term
 * that is a single weekend, …) instead of leaving an empty record to explain
 * itself.
 */
export function generateForClass(classId) {
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!c || !c.term_start || !c.term_end || !c.days) return 0;

  const wanted = new Set(
    String(c.days)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const upsert = db.prepare(
    `INSERT INTO occurrences
       (source_type, source_id, date, start_time, end_time, title, location, attendance_status)
     VALUES ('class', ?, ?, ?, ?, ?, ?, 'upcoming')
     ON CONFLICT(source_type, source_id, date) DO UPDATE SET
       start_time = excluded.start_time,
       end_time   = excluded.end_time,
       title      = excluded.title,
       location   = excluded.location`
  );

  const validDates = [];
  let d = c.term_start;
  let guard = 0;
  while (d <= c.term_end && guard < 1500) {
    if (wanted.has(weekdayCode(d))) {
      upsert.run(c.id, d, c.start_time, c.end_time, c.name, c.location);
      validDates.push(d);
    }
    d = addDays(d, 1);
    guard++;
  }

  // Prune future ('upcoming') occurrences that are no longer on the schedule
  // (e.g. the days-of-week or term dates changed). Never touch attended/missed.
  if (validDates.length === 0) {
    db.prepare(
      `DELETE FROM occurrences
        WHERE source_type = 'class' AND source_id = ? AND attendance_status = 'upcoming'`
    ).run(c.id);
  } else {
    const ph = validDates.map(() => '?').join(',');
    db.prepare(
      `DELETE FROM occurrences
        WHERE source_type = 'class' AND source_id = ?
          AND attendance_status = 'upcoming'
          AND date NOT IN (${ph})`
    ).run(c.id, ...validDates);
  }
  return validDates.length;
}

/** Keep a single occurrence in sync with an appointment/event. */
export function syncEventOccurrence(eventId) {
  const e = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  if (!e) return;

  const date = e.datetime_start.slice(0, 10);
  const st = e.datetime_start.slice(11, 16) || null;
  const et = e.datetime_end ? e.datetime_end.slice(11, 16) : null;

  // Drop any stale, not-yet-actioned occurrence (the date may have moved).
  db.prepare(
    `DELETE FROM occurrences
      WHERE source_type = 'event' AND source_id = ? AND attendance_status = 'upcoming'`
  ).run(e.id);

  db.prepare(
    `INSERT INTO occurrences
       (source_type, source_id, date, start_time, end_time, title, location, attendance_status)
     VALUES ('event', ?, ?, ?, ?, ?, ?, 'upcoming')
     ON CONFLICT(source_type, source_id, date) DO UPDATE SET
       start_time = excluded.start_time,
       end_time   = excluded.end_time,
       title      = excluded.title,
       location   = excluded.location`
  ).run(e.id, date, st, et, e.title, e.location);
}

export function deleteClassOccurrences(classId) {
  db.prepare(
    `DELETE FROM occurrences WHERE source_type = 'class' AND source_id = ?`
  ).run(classId);
}

export function deleteEventOccurrences(eventId) {
  db.prepare(
    `DELETE FROM occurrences WHERE source_type = 'event' AND source_id = ?`
  ).run(eventId);
}
