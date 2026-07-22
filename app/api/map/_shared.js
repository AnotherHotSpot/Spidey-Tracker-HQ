// Shared by app/api/map/route.js and app/api/map/[id]/route.js.
const FIELDS = ['kind', 'category', 'name', 'notes', 'lat', 'lng', 'points', 'color', 'person_id', 'weight', 'dash'];

export function normalize(input) {
  const out = {};
  for (const f of FIELDS) if (f in input) out[f] = input[f] === '' ? null : input[f];
  if ('points' in out && out.points && typeof out.points !== 'string') {
    out.points = JSON.stringify(out.points);
  }
  return out;
}

export function withPerson(row) {
  if (!row) return row;
  return { ...row, points: row.points ? JSON.parse(row.points) : null };
}

export const SELECT = `
  SELECT m.*, p.name AS person_name
    FROM map_items m
    LEFT JOIN people p ON p.id = m.person_id`;
