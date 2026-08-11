// Wipe all user data and start empty — no sample records. Keeps your settings
// and re-adds one default absence-email template so attendance emails work out
// of the box.  Run with:  npm run reset
//
// Deliberately untouched: settings, and every os_-prefixed HQ/OS table
// (os_events is append-only and trigger-protected; the vault index and brain
// rebuild themselves from the vault and the event history, not from this data).
//
// THIS FILE DESTROYS DATA AS A SIDE EFFECT OF BEING IMPORTED — or it used to.
// Everything below ran at module scope, so merely `import`ing reset.js (to
// syntax-check it, to read a constant, to let a bundler trace it) wiped the real
// database. That is exactly how it happened once. The guard at the bottom means
// the work now only runs when this file is the process entry point; `npm run
// reset` is unaffected. Keep it that way.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { db } from './db.js';

// Children before parents (foreign_keys is ON). This list must cover EVERY
// user-data table: leaving one out resurrects old rows after a "reset" —
// and worse, resetting id counters while old activity_events rows survived
// made new tasks collide with stale dedupe_keys, silently swallowing their
// completions.
const DATA_TABLES = [
  'occurrences', 'email_log', 'notifications', 'habit_logs', 'tasks',
  'transactions', 'budgets', 'habits', 'events', 'classes', 'email_templates',
  // map_items is retired but stays listed: tableExists() below filters it out
  // where it was dropped, and where it survived (non-empty) a reset must still
  // clear it rather than leave stale pins behind.
  'interactions', 'connections', 'group_members', 'groups', 'map_items',
  'people', 'activity_events', 'productivity_snapshots', 'goals', 'projects',
  'resume_entries', 'resume_sections', 'resumes',
];

export function resetAllData() {
  // `resume_entries`/`resume_sections` only exist on databases created before
  // the résumé document migration, so their absence is normal, not an error.
  const tableExists = (t) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);
  const present = DATA_TABLES.filter(tableExists);

  for (const t of present) db.exec(`DELETE FROM ${t};`);

  // Restart id counters at 1 — but ONLY for the wiped tables. A blanket
  // `DELETE FROM sqlite_sequence` would also reset os_events / os_llm_calls,
  // whose surviving history references those ids.
  db.prepare(
    `DELETE FROM sqlite_sequence WHERE name IN (${present.map(() => '?').join(',')})`
  ).run(...present);

  db.prepare(
    'INSERT INTO email_templates (name, subject, body) VALUES (?, ?, ?)'
  ).run(
    'Absence notice',
    'Absence — {class_name} on {date}',
    'Hi,\n\nI was unable to attend {class_name} on {date}. ' +
      'Please let me know if I missed anything I should follow up on.\n\nThank you,\n{my_name}'
  );
}

// Only wipe anything when this file IS the program being run (`npm run reset`).
// Importing it must be inert — see the warning at the top of the file.
const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  resetAllData();
  console.log('› HQ is now empty and ready for your own data.');
  db.close();
}
