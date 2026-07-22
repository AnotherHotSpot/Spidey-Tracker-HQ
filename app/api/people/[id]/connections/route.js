import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';
import { connectionsFor } from '../../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  const pid = Number(id);
  const otherId = Number(input.other_id);
  if (!otherId || otherId === pid) return err('pick a different person');
  if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(otherId)) {
    return err('other person not found');
  }
  const a = Math.min(pid, otherId);
  const b = Math.max(pid, otherId);
  db.prepare(
    `INSERT INTO connections (person_a, person_b, relationship, note) VALUES (?,?,?,?)
     ON CONFLICT(person_a, person_b) DO UPDATE SET relationship = excluded.relationship, note = excluded.note`
  ).run(a, b, input.relationship || null, input.note || null);
  return json({ ok: true, connections: connectionsFor(pid) }, { status: 201 });
}
