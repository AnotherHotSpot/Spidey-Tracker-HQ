import { db } from '@/backend/db';
import { recordActivity } from '@/backend/lib/activity';
import { dt, parseLocal } from '@/backend/lib/scoring';
import { json, err, body } from '@/lib/http';
import { STALE_DAYS } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM activity_events e WHERE e.project_id = p.id) AS event_count,
              (SELECT MIN(occurred_at) FROM activity_events e WHERE e.project_id = p.id) AS first_activity,
              (SELECT MAX(occurred_at) FROM activity_events e WHERE e.project_id = p.id) AS last_activity
         FROM projects p
        ORDER BY p.status = 'active' DESC, p.created_at DESC`
    )
    .all()
    .map((p) => {
      const ref = p.last_activity || p.started_at || p.created_at;
      const days = ref ? Math.floor((now - parseLocal(ref).getTime()) / 86400000) : null;
      return {
        ...p,
        tags: (() => { try { return JSON.parse(p.tags || '[]'); } catch { return []; } })(),
        days_since_activity: days,
        stale: p.status === 'active' && days != null && days >= STALE_DAYS,
      };
    });
  return json(rows);
}

export async function POST(req) {
  const { name, description = null, status = 'active', tags = [] } = await body(req);
  if (!name) return err('name required');
  const id = db
    .prepare(
      `INSERT INTO projects (name, description, status, started_at, tags)
       VALUES (?,?,?,?,?)`
    )
    .run(name, description, status, dt(new Date()), JSON.stringify(tags)).lastInsertRowid;
  recordActivity({
    source: 'projects',
    event_type: 'project.created',
    entity_id: id,
    project_id: id,
    metadata: { name },
  });
  return json(db.prepare('SELECT * FROM projects WHERE id = ?').get(id), { status: 201 });
}
