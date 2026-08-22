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
      // Fail loud, but say what to DO. This throw runs inside `next build`
      // too (Next evaluates every route module, and route modules import the
      // DB), where all the user sees otherwise is "Failed to collect page data
      // for /api/<whatever route the worker happened to reach first>" — which
      // points at an innocent file and reads like a Next bug.
      throw new Error(`[os] migration ${f} failed: ${e.message}${migrationHint(e)}`);
    }
  }
  return n;
}

/**
 * Turn a raw SQLite error into an instruction, for the failures that are about
 * the Node BINARY rather than about HQ. `node:sqlite` is compiled into Node, so
 * an optional module being absent is not something reinstalling HQ can fix —
 * only a different Node can (backend/lib/sqlite-caps.js has the matrix).
 */
function migrationHint(e) {
  const m = /no such module: (\w+)/i.exec(e.message || '');
  if (!m) return '';
  return (
    `\n  This Node (${process.version}) was built without SQLite's ${m[1]} module.` +
    '\n  Run `npm run doctor` for the details, or install Node 24 LTS from https://nodejs.org.'
  );
}

runMigrations();

export { db };
