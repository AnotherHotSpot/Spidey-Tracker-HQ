import { db } from '@/backend/db';
import { attendanceRate } from '@/backend/lib/attendance';
import { dateStr } from '@/backend/lib/dates';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/attendance/summary
// One row per class: the lifetime counts plus the meeting happening TODAY, if
// there is one. The Classes page renders every card's record and its one-click
// "I was there" button from this single response rather than one fetch per
// class. (Static segment, so it never collides with /api/attendance/:id.)
export async function GET() {
  const today = dateStr();

  const counts = db
    .prepare(
      `SELECT source_id AS class_id,
              SUM(attendance_status = 'attended') AS attended,
              SUM(attendance_status = 'missed')   AS missed,
              SUM(attendance_status = 'excused')  AS excused,
              SUM(attendance_status = 'pending')  AS pending,
              SUM(attendance_status = 'upcoming') AS upcoming
         FROM occurrences
        WHERE source_type = 'class'
        GROUP BY source_id`
    )
    .all();

  const todayByClass = new Map(
    db
      .prepare(
        `SELECT id, source_id AS class_id, date, start_time, end_time, attendance_status
           FROM occurrences
          WHERE source_type = 'class' AND date = ?`
      )
      .all(today)
      .map((o) => [o.class_id, o])
  );

  return json(
    counts.map((c) => ({
      ...c,
      ...attendanceRate(c),
      today: todayByClass.get(c.class_id) ?? null,
    }))
  );
}
