// Local safety net: snapshot the whole SQLite file to data/backups/, keeping
// the most recent N. A WAL checkpoint runs first so the copy is consistent.
import { db, dbPath } from '../db.js';
import { existsSync, mkdirSync, copyFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const backupDir = path.join(path.dirname(dbPath), 'backups');
const KEEP = 12;

export function makeBackup(reason = 'auto') {
  if (!existsSync(dbPath)) return null;
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* best effort */ }
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(backupDir, `hq-${ts}-${reason}.db`);
  copyFileSync(dbPath, dest);
  prune();
  return dest;
}

function prune() {
  const files = readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((f) => ({ f, t: statSync(path.join(backupDir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const x of files.slice(KEEP)) {
    try { unlinkSync(path.join(backupDir, x.f)); } catch { /* ignore */ }
  }
}

export function listBackups() {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const s = statSync(path.join(backupDir, f));
      return { file: f, size: s.size, at: new Date(s.mtimeMs).toISOString() };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

// Once-a-day startup backup (skips if the newest backup is < 20h old).
export function startupBackup() {
  const latest = listBackups()[0];
  if (latest && Date.now() - new Date(latest.at).getTime() < 20 * 3600 * 1000) return;
  try {
    const dest = makeBackup('startup');
    if (dest) console.log(`  backup → ${path.basename(dest)}`);
  } catch (e) {
    console.warn('[backup] failed:', e.message);
  }
}
