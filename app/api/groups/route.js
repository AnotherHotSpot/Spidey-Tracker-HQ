import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(
    db
      .prepare(
        `SELECT g.*, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count
           FROM groups g ORDER BY g.name COLLATE NOCASE`
      )
      .all()
  );
}

export async function POST(req) {
  const input = await body(req);
  if (!input.name) return err('name is required');
  const id = db
    .prepare('INSERT INTO groups (name, description, color) VALUES (?,?,?)')
    .run(input.name, input.description || null, input.color || null).lastInsertRowid;
  return json(db.prepare('SELECT * FROM groups WHERE id = ?').get(id), { status: 201 });
}
