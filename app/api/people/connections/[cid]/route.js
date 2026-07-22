// Static `connections` beats the sibling [id] segment in Next's resolution, so
// this keeps working without Express's declare-before-/:id ordering trick.
import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { cid } = await params;
  const cur = db.prepare('SELECT * FROM connections WHERE id = ?').get(cid);
  if (!cur) return err('not found', 404);
  const { relationship = cur.relationship, note = cur.note } = await body(req);
  db.prepare('UPDATE connections SET relationship = ?, note = ? WHERE id = ?').run(relationship, note, cid);
  return json({ ok: true });
}

export async function DELETE(req, { params }) {
  const { cid } = await params;
  db.prepare('DELETE FROM connections WHERE id = ?').run(cid);
  return noContent();
}
