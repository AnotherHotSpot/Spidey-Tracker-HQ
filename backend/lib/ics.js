// iCalendar (.ics) export.
//
// Extracted from backend/routes/data.js so both stacks build byte-identical
// calendars during the migration. Classes + appointments (every generated
// occurrence) plus open task deadlines, as floating local times — importable
// into any calendar app.
import { db } from '../db.js';

function icsEscape(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

// RFC 5545 line folding: continuation lines start with a space.
function fold(line) {
  const out = [];
  let s = line;
  while (s.length > 74) {
    out.push(s.slice(0, 74));
    s = ' ' + s.slice(74);
  }
  out.push(s);
  return out.join('\r\n');
}

function vevent({ uid, date, startTime, endTime, title, location, description }) {
  const d = date.replaceAll('-', '');
  const lines = ['BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`];
  if (startTime) {
    const st = startTime.replace(':', '') + '00';
    lines.push(`DTSTART:${d}T${st}`);
    // Default a missing end to start + 1 hour.
    let et = endTime;
    if (!et) {
      const [h, m] = startTime.split(':').map(Number);
      et = `${String(Math.min(h + 1, 23)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
    lines.push(`DTEND:${d}T${et.replace(':', '')}00`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${d}`);
  }
  lines.push(`SUMMARY:${icsEscape(title)}`);
  if (location) lines.push(`LOCATION:${icsEscape(location)}`);
  if (description) lines.push(`DESCRIPTION:${icsEscape(description)}`);
  lines.push('END:VEVENT');
  return lines;
}

/** The whole calendar as an .ics string (CRLF-terminated, per RFC 5545). */
export function buildIcs() {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HQ//Life Manager//EN',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:HQ',
  ];

  const occurrences = db
    .prepare(
      `SELECT id, source_type, date, start_time, end_time, title, location
         FROM occurrences ORDER BY date`
    )
    .all();
  for (const o of occurrences) {
    lines.push(
      ...vevent({
        uid: `hq-occ-${o.id}@hq.local`,
        date: o.date,
        startTime: o.start_time,
        endTime: o.end_time,
        title: o.title || '(untitled)',
        location: o.location,
        description: o.source_type === 'class' ? 'Class meeting (HQ)' : 'Appointment (HQ)',
      })
    );
  }

  const tasks = db
    .prepare(`SELECT id, title, due_date, priority FROM tasks WHERE status = 'open' AND due_date IS NOT NULL`)
    .all();
  for (const t of tasks) {
    const date = t.due_date.slice(0, 10);
    const time = t.due_date.slice(11, 16) || null;
    lines.push(
      ...vevent({
        uid: `hq-task-${t.id}@hq.local`,
        date,
        startTime: time,
        endTime: null,
        title: `⚑ ${t.title}`,
        description: `Task due (HQ) · priority ${t.priority}`,
      })
    );
  }

  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

// Parent tables before children so an FK-off import restores cleanly.
//
// `map_items` is retired (v0.127.0) but deliberately still listed: the drop
// migration in backend/db.js only fires when the table is EMPTY, so a database
// that actually held pins keeps them — and dropping the name from this list
// would quietly exclude those rows from every backup taken afterwards. Callers
// filter through tablesPresent() instead.
export const TABLES = [
  'settings', 'email_templates', 'classes', 'events', 'occurrences', 'tasks',
  'transactions', 'budgets', 'habits', 'habit_logs', 'email_log',
  'notifications', 'people', 'groups', 'connections', 'interactions',
  'group_members', 'map_items',
  'projects', 'goals', 'activity_events', 'productivity_snapshots',
];

/**
 * TABLES filtered to the ones this database actually has. Retired tables and
 * pre-migration leftovers both come and go depending on how old the file is,
 * and a bare `SELECT * FROM <gone>` turns the whole export into a 500.
 */
export function tablesPresent(db) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?");
  return TABLES.filter((t) => !!exists.get(t));
}
