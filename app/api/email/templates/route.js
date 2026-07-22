import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(db.prepare('SELECT * FROM email_templates ORDER BY id').all());
}

export async function POST(req) {
  const { name, subject, body: text } = await body(req);
  if (!name || !subject || !text) return err('name, subject and body are required');
  const id = db
    .prepare('INSERT INTO email_templates (name, subject, body) VALUES (?, ?, ?)')
    .run(name, subject, text).lastInsertRowid;
  return json(db.prepare('SELECT * FROM email_templates WHERE id = ?').get(id), { status: 201 });
}
