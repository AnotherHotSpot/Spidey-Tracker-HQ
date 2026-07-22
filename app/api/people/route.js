import { db } from '@/backend/db';
import { json, err, q, body } from '@/lib/http';
import { normalizePerson } from './_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { group } = q(req);
  const base = `SELECT p.id, p.name, p.nickname, p.tags,
              (SELECT COUNT(*) FROM connections c WHERE c.person_a = p.id OR c.person_b = p.id) AS connection_count,
              (SELECT COUNT(*) FROM interactions i WHERE i.person_id = p.id) AS note_count
         FROM people p`;
  const people = group
    ? db
        .prepare(`${base} JOIN group_members m ON m.person_id = p.id WHERE m.group_id = ? ORDER BY p.name COLLATE NOCASE`)
        .all(group)
    : db.prepare(`${base} ORDER BY p.name COLLATE NOCASE`).all();
  return json(people);
}

export async function POST(req) {
  const p = normalizePerson(await body(req));
  if (!p.name) return err('name is required');
  const cols = Object.keys(p);
  const id = db
    .prepare(`INSERT INTO people (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => p[k])).lastInsertRowid;
  return json(db.prepare('SELECT * FROM people WHERE id = ?').get(id), { status: 201 });
}
