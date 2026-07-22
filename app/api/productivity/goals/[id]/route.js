import { db } from '@/backend/db';
import { removeActivity, refreshGoalStatuses } from '@/backend/lib/activity';
import { updateGoal } from '@/backend/lib/goals';
import { goalView, goalPeriods, goalTimeline } from '@/backend/lib/productivity';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Detail view: the live goal plus its closed-period history and manual timeline.
export async function GET(req, { params }) {
  const { id } = await params;
  refreshGoalStatuses();
  const g = db.prepare('SELECT * FROM goals WHERE id = ?').get(id);
  if (!g) return err('not found', 404);
  return json({ ...goalView(g), periods: goalPeriods(g.id), timeline: goalTimeline(g.id) });
}

export async function PATCH(req, { params }) {
  const { id } = await params;
  const g = updateGoal(id, await body(req));
  if (g.error) return err('not found', 404);
  return json(g);
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  // Sweep the goal's meta-events (check-ins + met bonus) BEFORE deleting the
  // row — the FK is ON DELETE SET NULL, so afterwards they'd be unfindable.
  // Real auto-logged activity is untouched.
  const meta = db
    .prepare(`SELECT dedupe_key FROM activity_events
               WHERE goal_id = ? AND event_type IN ('goal.progress', 'goal.met') AND dedupe_key IS NOT NULL`)
    .all(id);
  for (const m of meta) removeActivity(m.dedupe_key);
  db.prepare('DELETE FROM goals WHERE id = ?').run(id);
  return noContent();
}
