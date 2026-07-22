import { db } from '@/backend/db';
import { json, err, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/calendar?start=YYYY-MM-DD&end=YYYY-MM-DD
// Returns every occurrence (classes + appointments) plus task deadlines in the
// range, so the calendar can render one merged view.
export async function GET(req) {
  const { start, end } = q(req);
  if (!start || !end) return err('start and end are required');

  const occurrences = db
    .prepare(
      `SELECT o.id, o.source_type, o.source_id, o.date, o.start_time, o.end_time,
              o.title, o.location, o.attendance_status, e.category AS category
         FROM occurrences o
         LEFT JOIN events e
           ON o.source_type = 'event' AND o.source_id = e.id
        WHERE o.date BETWEEN ? AND ?
        ORDER BY o.date, COALESCE(o.start_time, '99:99')`
    )
    .all(start, end);

  const tasks = db
    .prepare(
      `SELECT t.id, t.title, t.due_date, t.priority, t.status, t.class_id,
              c.name AS class_name
         FROM tasks t
         LEFT JOIN classes c ON c.id = t.class_id
        WHERE substr(t.due_date, 1, 10) BETWEEN ? AND ?
        ORDER BY t.due_date`
    )
    .all(start, end);

  // Birthdays from People, projected onto every year the range touches.
  const people = db
    .prepare(`SELECT id, name, birthday FROM people WHERE birthday IS NOT NULL AND birthday <> ''`)
    .all();
  const birthdays = [];
  const startYear = Number(start.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  for (const p of people) {
    const [birthYear, mm, dd] = p.birthday.split('-');
    if (!mm || !dd) continue;
    for (let y = startYear; y <= endYear; y++) {
      let day = dd;
      // Feb 29 birthdays celebrate on Feb 28 in non-leap years.
      const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
      if (mm === '02' && dd === '29' && !leap) day = '28';
      const date = `${y}-${mm}-${day}`;
      if (date >= start && date <= end) {
        const turns = Number(birthYear) > 1900 && Number(birthYear) < y ? y - Number(birthYear) : null;
        birthdays.push({ id: p.id, name: p.name, date, turns });
      }
    }
  }

  return json({ occurrences, tasks, birthdays });
}
