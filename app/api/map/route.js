import { db } from '@/backend/db';
import { json, err, body } from '@/lib/http';
import { normalize, withPerson, SELECT } from './_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(db.prepare(`${SELECT} ORDER BY m.created_at`).all().map(withPerson));
}

export async function POST(req) {
  const m = normalize(await body(req));
  const needsPoints = m.kind === 'line' || m.kind === 'area';
  if (!m.kind || (m.kind === 'marker' && (m.lat == null || m.lng == null)) || (needsPoints && !m.points)) {
    return err('marker needs lat/lng, line/area needs points');
  }
  const cols = Object.keys(m);
  const id = db
    .prepare(`INSERT INTO map_items (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => m[k])).lastInsertRowid;
  return json(withPerson(db.prepare(`${SELECT} WHERE m.id = ?`).get(id)), { status: 201 });
}
