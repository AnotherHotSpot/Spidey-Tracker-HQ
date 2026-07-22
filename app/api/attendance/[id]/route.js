import { markAttendance } from '@/backend/lib/attendance';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/attendance/:occurrenceId  { status: attended|missed|excused|pending }
export async function POST(req, { params }) {
  const { id } = await params;
  const { status } = await body(req);
  if (!['attended', 'missed', 'excused', 'pending', 'upcoming'].includes(status)) {
    return err('invalid status');
  }
  const occ = markAttendance(id, status);
  if (!occ) return err('not found', 404);
  return json(occ);
}
