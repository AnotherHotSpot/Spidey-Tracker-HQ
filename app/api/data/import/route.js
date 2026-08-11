import { db } from '@/backend/db';
import { makeBackup } from '@/backend/lib/backup';
import { tablesPresent } from '@/backend/lib/ics';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Restore from a previously exported JSON. Backs up first, replaces everything.
export async function POST(req) {
  const data = await body(req);
  if (!data || !data.tables) return err('Not a valid HQ export file.');
  makeBackup('pre-import');
  db.exec('PRAGMA foreign_keys = OFF;');
  // node:sqlite has no .transaction() — BEGIN/COMMIT/ROLLBACK by hand.
  db.exec('BEGIN');
  try {
    // An export from an older HQ can name tables this database no longer has
    // (map_items, the pre-migration résumé tables). Skipping them beats a
    // rolled-back import that restores nothing.
    for (const t of tablesPresent(db)) {
      if (!Array.isArray(data.tables[t])) continue;
      db.exec(`DELETE FROM ${t};`);
      const rows = data.tables[t];
      if (!rows.length) continue;
      // Column names are interpolated into SQL, so they must come from the
      // TABLE, never from the uploaded file. Intersect the file's keys with the
      // table's real columns — an unknown/crafted key is dropped, not injected.
      const real = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
      const cols = Object.keys(rows[0]).filter((c) => real.has(c));
      if (!cols.length) continue;
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      for (const r of rows) stmt.run(...cols.map((c) => (r[c] === undefined ? null : r[c])));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys = ON;');
    return json({ error: e.message }, { status: 500 });
  }
  db.exec('PRAGMA foreign_keys = ON;');
  return json({ ok: true });
}
