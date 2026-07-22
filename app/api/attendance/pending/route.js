import { db } from '@/backend/db';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Occurrences awaiting a decision (end time passed, still pending).
export async function GET() {
  return json(
    db
      .prepare(
        `SELECT id, source_type, source_id, title, location, date, start_time, end_time
           FROM occurrences
          WHERE attendance_status = 'pending'
          ORDER BY date DESC, COALESCE(end_time, '99:99') DESC`
      )
      .all()
  );
}
