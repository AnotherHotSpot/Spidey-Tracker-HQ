import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
  if (!group) return err('not found', 404);
  const members = db
    .prepare(
      `SELECT m.id AS membership_id, m.group_role, m.group_notes,
              p.id, p.name, p.nickname
         FROM group_members m JOIN people p ON p.id = m.person_id
        WHERE m.group_id = ? ORDER BY p.name COLLATE NOCASE`
    )
    .all(id);
  return json({ group, members });
}

export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const { name = cur.name, description = cur.description, color = cur.color } = await body(req);
  db.prepare('UPDATE groups SET name = ?, description = ?, color = ? WHERE id = ?').run(
    name, description, color, id
  );
  return json(db.prepare('SELECT * FROM groups WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM groups WHERE id = ?').run(id);
  return noContent();
}
