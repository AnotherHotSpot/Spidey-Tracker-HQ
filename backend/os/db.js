// HQ/OS migration runner. Applies backend/migrations/*.sql in filename order,
// exactly once each, recorded in os_migrations. Runs on import (same idiom as
// backend/db.js). Never touches pre-OS tables — all OS tables are os_-prefixed.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db.js';

const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations'
);

export function runMigrations() {
  db.exec(`CREATE TABLE IF NOT EXISTS os_migrations (
    name       TEXT PRIMARY KEY,
    applied_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  const applied = new Set(
    db.prepare('SELECT name FROM os_migrations').all().map((r) => r.name)
  );
  let files = [];
  try {
    files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  } catch {
    return 0; // no migrations dir — nothing to do
  }
  let n = 0;
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = readFileSync(path.join(migrationsDir, f), 'utf8');
    // node:sqlite has no .transaction() — BEGIN/COMMIT/ROLLBACK by hand.
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO os_migrations (name) VALUES (?)').run(f);
      db.exec('COMMIT');
      n++;
      console.log(`  [os] migration applied: ${f}`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`[os] migration ${f} failed: ${e.message}`); // fail loud
    }
  }
  return n;
}

runMigrations();

export { db };
