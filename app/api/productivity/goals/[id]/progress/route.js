import { db } from '@/backend/db';
import { logProgress } from '@/backend/lib/goals';
import { goalView } from '@/backend/lib/productivity';
import { removeActivityById, refreshGoalStatuses } from '@/backend/lib/activity';
import { json, err, body, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Log an arbitrary-amount progress point — the +N / set-% controls on the Goals
// page and the log_goal_progress agent tool. Distinct from the daily ✓ (/checkin,
// one toggle per day); these accumulate and are undone individually below.
export async function POST(req, { params }) {
  const { id } = await params;
  const b = await body(req);
  const res = logProgress(id, { amount: b.amount, mode: b.mode, date: b.date, note: b.note });
  if (res.error) return err(res.error, /No goal/.test(res.error) ? 404 : 400);
  return json(res);
}

// Undo one manual progress point by its event id (?event=123). Scoped to this
// goal's own goal.progress rows so nothing else can be removed through here.
export async function DELETE(req, { params }) {
  const { id } = await params;
  const { event } = q(req);
  if (!event) return err('event id required');
  const row = db
    .prepare(`SELECT id FROM activity_events
               WHERE id = ? AND goal_id = ? AND event_type = 'goal.progress'`)
    .get(event, id);
  if (!row) return err('not found', 404);
  removeActivityById(Number(event));
  refreshGoalStatuses();
  return json(goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(id)));
}
