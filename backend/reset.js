// Wipe all user data and start empty — no sample records. Keeps your settings
// and re-adds one default absence-email template so attendance emails work out
// of the box.  Run with:  npm run reset
//
// Deliberately untouched: settings, and every os_-prefixed HQ/OS table
// (os_events is append-only and trigger-protected; the vault index and brain
// rebuild themselves from the vault and the event history, not from this data).
import { db } from './db.js';

// Children before parents (foreign_keys is ON). This list must cover EVERY
// user-data table: leaving one out resurrects old rows after a "reset" —
// and worse, resetting id counters while old activity_events rows survived
// made new tasks collide with stale dedupe_keys, silently swallowing their
// completions.
const DATA_TABLES = [
  'occurrences', 'email_log', 'notifications', 'habit_logs', 'tasks',
  'transactions', 'budgets', 'habits', 'events', 'classes', 'email_templates',
  'interactions', 'connections', 'group_members', 'groups', 'map_items',
  'people', 'activity_events', 'productivity_snapshots', 'goals', 'projects',
  'resume_entries', 'resume_sections', 'resumes',
];

for (const t of DATA_TABLES) db.exec(`DELETE FROM ${t};`);

// Restart id counters at 1 — but ONLY for the wiped tables. A blanket
// `DELETE FROM sqlite_sequence` would also reset os_events / os_llm_calls,
// whose surviving history references those ids.
db.prepare(
  `DELETE FROM sqlite_sequence WHERE name IN (${DATA_TABLES.map(() => '?').join(',')})`
).run(...DATA_TABLES);

db.prepare(
  'INSERT INTO email_templates (name, subject, body) VALUES (?, ?, ?)'
).run(
  'Absence notice',
  'Absence — {class_name} on {date}',
  'Hi,\n\nI was unable to attend {class_name} on {date}. ' +
    'Please let me know if I missed anything I should follow up on.\n\nThank you,\n{my_name}'
);

console.log('› HQ is now empty and ready for your own data.');
db.close();
