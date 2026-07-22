import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  if (!input.body) return err('body is required');
  const rowId = db
    .prepare('INSERT INTO interactions (person_id, date, kind, body) VALUES (?,?,?,?)')
    .run(id, input.date || null, input.kind || 'note', input.body).lastInsertRowid;
  return json(db.prepare('SELECT * FROM interactions WHERE id = ?').get(rowId), { status: 201 });
}
