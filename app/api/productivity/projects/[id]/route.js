import { db } from '@/backend/db';
import { recordActivity, removeActivity } from '@/backend/lib/activity';
import { dt } from '@/backend/lib/scoring';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const input = await body(req);
  const allowed = ['name', 'description', 'status', 'tags'];
  const p = {};
  for (const f of allowed) if (f in input) p[f] = input[f];
  if ('tags' in p && typeof p.tags !== 'string') p.tags = JSON.stringify(p.tags || []);
  p.updated_at = dt(new Date());
  if (p.status === 'shipped' && cur.status !== 'shipped') p.completed_at = dt(new Date());
  const cols = Object.keys(p);
  db.prepare(`UPDATE projects SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
    ...cols.map((k) => p[k]), id
  );
  if (p.status === 'shipped' && cur.status !== 'shipped') {
    recordActivity({
      source: 'projects',
      event_type: 'project.shipped', // heavy weight — shipping is the point
      entity_id: cur.id,
      project_id: cur.id,
      metadata: { name: cur.name },
    });
  } else if ('status' in p && cur.status === 'shipped' && p.status !== 'shipped') {
    removeActivity(`projects:project.shipped:${cur.id}`); // un-shipped — score reflects truth
  }
  return json(db.prepare('SELECT * FROM projects WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  removeActivity(`projects:project.created:${id}`);
  removeActivity(`projects:project.shipped:${id}`);
  return noContent();
}
