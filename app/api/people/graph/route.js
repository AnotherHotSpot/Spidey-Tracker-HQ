import { db } from '@/backend/db';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const nodes = db
    .prepare(
      `SELECT p.id, p.name, p.pos_x, p.pos_y,
              (SELECT COUNT(*) FROM connections c WHERE c.person_a = p.id OR c.person_b = p.id) AS degree
         FROM people p`
    )
    .all();
  const edges = db.prepare('SELECT id, person_a, person_b, relationship FROM connections').all();
  const groups = db
    .prepare('SELECT id, name, color FROM groups ORDER BY name COLLATE NOCASE')
    .all()
    .map((g) => ({
      ...g,
      members: db.prepare('SELECT person_id FROM group_members WHERE group_id = ?').all(g.id).map((r) => r.person_id),
    }));
  return json({ nodes, edges, groups });
}
