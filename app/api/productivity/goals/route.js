import { db } from '@/backend/db';
import { goalView } from '@/backend/lib/productivity';
import { refreshGoalStatuses } from '@/backend/lib/activity';
import { createGoal } from '@/backend/lib/goals';
import { json, err, q, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  refreshGoalStatuses(); // lazy status promotion — cheap at this scale
  const { status } = q(req);
  const rows = status
    ? db.prepare('SELECT * FROM goals WHERE status = ? ORDER BY period_end').all(status)
    : db
        .prepare(`SELECT * FROM goals WHERE status != 'archived' ORDER BY status='active' DESC, period_end`)
        .all();
  return json(rows.map((g) => goalView(g)));
}

export async function POST(req) {
  const g = createGoal(await body(req));
  if (g.error) return err(g.error);
  return json(g, { status: 201 });
}
