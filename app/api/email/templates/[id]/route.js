import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM email_templates WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const { name = cur.name, subject = cur.subject, body: text = cur.body } = await body(req);
  db.prepare('UPDATE email_templates SET name = ?, subject = ?, body = ? WHERE id = ?').run(
    name, subject, text, id
  );
  return json(db.prepare('SELECT * FROM email_templates WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM email_templates WHERE id = ?').run(id);
  return noContent();
}
