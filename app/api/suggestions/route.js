import { db } from '@/backend/db';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Frequently-used values for autofill/autocomplete, ranked by how often they
// appear across your data. Powers the <datalist> autocompletes in the forms.
export async function GET() {
  const locations = db
    .prepare(
      `SELECT v FROM (
         SELECT location v FROM events   WHERE location IS NOT NULL AND location <> ''
         UNION ALL SELECT location FROM classes WHERE location IS NOT NULL AND location <> ''
         UNION ALL SELECT location FROM people  WHERE location IS NOT NULL AND location <> ''
       ) GROUP BY v ORDER BY COUNT(*) DESC, v COLLATE NOCASE LIMIT 60`
    )
    .all()
    .map((r) => r.v);

  const categories = db
    .prepare(
      `SELECT v FROM (
         SELECT category v FROM transactions WHERE category IS NOT NULL AND category <> ''
         UNION ALL SELECT category FROM events WHERE category IS NOT NULL AND category <> ''
       ) GROUP BY v ORDER BY COUNT(*) DESC, v COLLATE NOCASE LIMIT 40`
    )
    .all()
    .map((r) => r.v);

  const relationships = db
    .prepare(
      `SELECT relationship v FROM connections
        WHERE relationship IS NOT NULL AND relationship <> ''
        GROUP BY relationship ORDER BY COUNT(*) DESC LIMIT 30`
    )
    .all()
    .map((r) => r.v);

  // Traits are comma-lists — split and tally.
  const traitCounts = {};
  for (const row of db.prepare(`SELECT traits FROM people WHERE traits IS NOT NULL AND traits <> ''`).all()) {
    for (const t of String(row.traits).split(',').map((x) => x.trim()).filter(Boolean)) {
      traitCounts[t] = (traitCounts[t] || 0) + 1;
    }
  }
  const traits = Object.entries(traitCounts).sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 40);

  return json({ locations, categories, relationships, traits });
}
