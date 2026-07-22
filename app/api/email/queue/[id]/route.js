import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Edit a queued email before sending.
export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM email_log WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const { recipient = cur.recipient, subject = cur.subject, body: text = cur.body } = await body(req);
  db.prepare('UPDATE email_log SET recipient = ?, subject = ?, body = ? WHERE id = ?').run(
    recipient, subject, text, id
  );
  return json(db.prepare('SELECT * FROM email_log WHERE id = ?').get(id));
}
