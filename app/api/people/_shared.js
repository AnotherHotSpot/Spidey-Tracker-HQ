// Shared by the people route handlers.
import { db } from '@/backend/db';

const P_FIELDS = [
  'name', 'nickname', 'how_met', 'location', 'phone', 'email', 'tags', 'traits', 'birthday', 'notes',
  'lat', 'lng', // the Spidey Map pin; both null = listed but not placed
];

export function normalizePerson(input) {
  const out = {};
  for (const f of P_FIELDS) if (f in input) out[f] = input[f] === '' ? null : input[f];
  if (Array.isArray(out.tags)) out.tags = out.tags.join(',');
  if (Array.isArray(out.traits)) out.traits = out.traits.join(',');
  // Coordinates arrive as strings from form inputs and as numbers from a map
  // click. Store REAL either way, and refuse anything off-globe rather than
  // writing a pin MapLibre will silently drop or wrap to the wrong hemisphere.
  for (const [k, limit] of [['lat', 90], ['lng', 180]]) {
    if (!(k in out) || out[k] == null) continue;
    const n = Number(out[k]);
    out[k] = Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
  }
  return out;
}

export function connectionsFor(personId) {
  const rows = db
    .prepare(
      `SELECT c.id AS connection_id, c.relationship, c.note,
              CASE WHEN c.person_a = ? THEN c.person_b ELSE c.person_a END AS other_id
         FROM connections c
        WHERE c.person_a = ? OR c.person_b = ?`
    )
    .all(personId, personId, personId);
  const nameOf = db.prepare('SELECT id, name, nickname, pos_x, pos_y FROM people WHERE id = ?');
  return rows
    .map((r) => ({
      connection_id: r.connection_id,
      relationship: r.relationship,
      note: r.note,
      person: nameOf.get(r.other_id),
    }))
    .filter((r) => r.person)
    .sort((a, b) => a.person.name.localeCompare(b.person.name));
}
