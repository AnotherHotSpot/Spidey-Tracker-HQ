import { db } from '@/backend/db';
import { json, err, q, body } from '@/lib/http';
import { normalizePerson } from './_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { group } = q(req);
  // The extra columns feed the People sidebar: `traits`/`how_met`/`location`/
  // `email` so search matches more than the name, `last_interaction` for the
  // "last touched" line + sort, `created_at` for the newest-first sort.
  // NOT named `last_contact`: the Content Protocol mask routes any key
  // containing "contact" to the NAME masker, which would rewrite the date as a
  // fake person's name (backend/os/content-mask.js keyKind).
  // `groups` is a comma-joined name list rather than a join per row: the Spidey
  // Map contacts panel colours and filters pins by group, and at this scale one
  // grouped subquery beats N follow-up requests from the client.
  const base = `SELECT p.id, p.name, p.nickname, p.tags, p.traits, p.how_met, p.location, p.email, p.phone,
              p.notes, p.lat, p.lng, p.created_at,
              (SELECT GROUP_CONCAT(g.id) FROM group_members m JOIN groups g ON g.id = m.group_id
                WHERE m.person_id = p.id) AS group_ids,
              (SELECT COUNT(*) FROM connections c WHERE c.person_a = p.id OR c.person_b = p.id) AS connection_count,
              (SELECT COUNT(*) FROM interactions i WHERE i.person_id = p.id) AS note_count,
              (SELECT MAX(COALESCE(i.date, DATE(i.created_at))) FROM interactions i WHERE i.person_id = p.id) AS last_interaction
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
