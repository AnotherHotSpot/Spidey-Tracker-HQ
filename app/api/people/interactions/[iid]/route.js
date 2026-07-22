import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { iid } = await params;
  const cur = db.prepare('SELECT * FROM interactions WHERE id = ?').get(iid);
  if (!cur) return err('not found', 404);
  const { body: text = cur.body, date = cur.date, kind = cur.kind } = await body(req);
  db.prepare('UPDATE interactions SET body = ?, date = ?, kind = ? WHERE id = ?').run(text, date, kind, iid);
  return json(db.prepare('SELECT * FROM interactions WHERE id = ?').get(iid));
}

export async function DELETE(req, { params }) {
  const { iid } = await params;
  db.prepare('DELETE FROM interactions WHERE id = ?').run(iid);
  return noContent();
}
