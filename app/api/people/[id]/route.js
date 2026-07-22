import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';
import { normalizePerson, connectionsFor } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const person = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
  if (!person) return err('not found', 404);
  const interactions = db
    .prepare('SELECT * FROM interactions WHERE person_id = ? ORDER BY COALESCE(date, created_at) DESC, id DESC')
    .all(id);
  const groups = db
    .prepare(
      `SELECT g.id AS group_id, g.name, g.color, g.description,
              m.group_role, m.group_notes
         FROM group_members m JOIN groups g ON g.id = m.group_id
        WHERE m.person_id = ? ORDER BY g.name COLLATE NOCASE`
    )
    .all(id);
  return json({ person, connections: connectionsFor(person.id), interactions, groups });
}

export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const p = normalizePerson(await body(req));
  const cols = Object.keys(p);
  if (cols.length) {
    db.prepare(
      `UPDATE people SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...cols.map((k) => p[k]), id);
  }
  return json(db.prepare('SELECT * FROM people WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM people WHERE id = ?').run(id);
  return noContent();
}
