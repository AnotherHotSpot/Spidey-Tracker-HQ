import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  const personId = Number(input.person_id);
  if (!personId) return err('person_id required');
  db.prepare(
    `INSERT INTO group_members (group_id, person_id, group_role, group_notes) VALUES (?,?,?,?)
     ON CONFLICT(group_id, person_id) DO NOTHING`
  ).run(id, personId, input.group_role || null, input.group_notes || null);
  return json({ ok: true }, { status: 201 });
}
