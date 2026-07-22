import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { id, personId } = await params;
  const cur = db
    .prepare('SELECT * FROM group_members WHERE group_id = ? AND person_id = ?')
    .get(id, personId);
  if (!cur) return err('not a member', 404);
  const { group_role = cur.group_role, group_notes = cur.group_notes } = await body(req);
  db.prepare('UPDATE group_members SET group_role = ?, group_notes = ? WHERE id = ?').run(
    group_role, group_notes, cur.id
  );
  return json({ ok: true });
}

export async function DELETE(req, { params }) {
  const { id, personId } = await params;
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND person_id = ?').run(id, personId);
  return noContent();
}
