import { db } from '@/backend/db';
import { goalView } from '@/backend/lib/productivity';
import { recordActivity, removeActivity, refreshGoalStatuses } from '@/backend/lib/activity';
import { dt, ymd } from '@/backend/lib/scoring';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One-tap "I did it today" — toggles a manual progress point for the day.
// One per goal per day (dedupe key), so tapping twice just un-checks.
export async function POST(req, { params }) {
  const { id } = await params;
  const g = db.prepare('SELECT * FROM goals WHERE id = ?').get(id);
  if (!g) return err('not found', 404);
  const today = ymd(new Date());
  const date = (await body(req))?.date || today;
  const key = `goals:goal.progress:${g.id}:${date}`;
  const existing = db.prepare('SELECT 1 FROM activity_events WHERE dedupe_key = ?').get(key);
  if (existing) {
    removeActivity(key);
  } else {
    recordActivity({
      source: 'manual',
      event_type: 'goal.progress',
      entity_id: g.id,
      goal_id: g.id,
      project_id: g.project_id || null,
      occurred_at: date === today ? dt(new Date()) : `${date} 12:00:00`,
      metadata: { value: 1, title: g.title, date },
      dedupe_key: key,
    });
  }
  refreshGoalStatuses();
  return json(goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(g.id)));
}
