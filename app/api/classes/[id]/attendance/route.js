import { db } from '@/backend/db';
import { attendanceRate } from '@/backend/lib/attendance';
import { dateStr } from '@/backend/lib/dates';
import { json, err } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/classes/:id/attendance — the full meeting-by-meeting record for one
// class: every generated occurrence with its status, newest first, plus the
// same summary the Classes cards show. Writes still go through
// POST /api/attendance/:occurrenceId so absence emails and the productivity
// auto-log stay on one path.
export async function GET(req, { params }) {
  const { id } = await params;
  const cls = db
    .prepare('SELECT id, name, days, start_time, end_time, term_start, term_end FROM classes WHERE id = ?')
    .get(id);
  if (!cls) return err('not found', 404);

  const occurrences = db
    .prepare(
      `SELECT id, date, start_time, end_time, location, attendance_status
         FROM occurrences
        WHERE source_type = 'class' AND source_id = ?
        ORDER BY date DESC`
    )
    .all(id);

  const counts = { attended: 0, missed: 0, excused: 0, pending: 0, upcoming: 0 };
  for (const o of occurrences) {
    if (o.attendance_status in counts) counts[o.attendance_status] += 1;
  }

  const today = dateStr();
  return json({
    class: cls,
    today: occurrences.find((o) => o.date === today) ?? null,
    summary: { ...counts, ...attendanceRate(counts), total: occurrences.length },
    occurrences,
  });
}
