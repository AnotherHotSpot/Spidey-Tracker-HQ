// Sample data so the dashboard looks alive before you enter anything real.
//   node backend/seed.js          -> insert sample data (skips if data exists)
//   node backend/seed.js --reset  -> wipe all tables first, then insert
import { db } from './db.js';
import { dateStr, timeStr, monthStr, addDays } from './lib/dates.js';
import { generateForClass, syncEventOccurrence } from './lib/occurrences.js';

const reset = process.argv.includes('--reset');

const TABLES = [
  'occurrences',
  'email_log',
  'notifications',
  'habit_logs',
  'tasks',
  'transactions',
  'budgets',
  'habits',
  'events',
  'classes',
  'email_templates',
];

if (reset) {
  for (const t of TABLES) db.exec(`DELETE FROM ${t};`);
  console.log('› Cleared existing data.');
}

const hasData = db.prepare('SELECT COUNT(*) AS n FROM classes').get().n > 0;
if (hasData && !reset) {
  console.log('Data already present — run with --reset to reseed. Nothing to do.');
  process.exit(0);
}

const today = dateStr();
const month = monthStr();
const now = timeStr();
const termStart = addDays(today, -30);
const termEnd = addDays(today, 75);

// --- Classes ---------------------------------------------------------
const insClass = db.prepare(
  `INSERT INTO classes
     (name, location, days, start_time, end_time, term_start, term_end,
      professor_name, professor_email, notes, email_mode, grace_minutes,
      attendance_recipient)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
);
const cs = insClass.run(
  'CS 361 — Software Engineering',
  'Engineering Hall 210',
  'Mon,Wed,Fri',
  '10:00',
  '10:50',
  termStart,
  termEnd,
  'Dr. Alvarez',
  'alvarez@example.edu',
  'Bring laptop for lab days.',
  'review',
  120,
  'professor'
).lastInsertRowid;
const math = insClass.run(
  'MATH 254 — Vector Calculus',
  'Science Center 149',
  'Tue,Thu',
  '13:00',
  '14:20',
  termStart,
  termEnd,
  'Dr. Chen',
  'chen@example.edu',
  null,
  'review',
  120,
  'self'
).lastInsertRowid;
const sec = insClass.run(
  'CYB 410 — Applied Security',
  'Online / Zoom',
  'Mon,Wed',
  '15:00',
  '16:15',
  termStart,
  termEnd,
  'Prof. Okafor',
  'okafor@example.edu',
  'Recorded; still counts for attendance.',
  'auto',
  180,
  'professor'
).lastInsertRowid;

// --- Appointments / events ------------------------------------------
const insEvent = db.prepare(
  `INSERT INTO events
     (title, datetime_start, datetime_end, location, category, notes, reminder_lead)
   VALUES (?,?,?,?,?,?,?)`
);
insEvent.run(
  'Dentist cleaning',
  `${today} 14:00`,
  `${today} 14:45`,
  'Downtown Dental',
  'medical',
  'Bring insurance card.',
  120
);
insEvent.run(
  'Advising meeting',
  `${addDays(today, 2)} 11:00`,
  `${addDays(today, 2)} 11:30`,
  'Advising Center',
  'academic',
  null,
  30
);
insEvent.run(
  'Gym — leg day',
  `${today} 18:00`,
  `${today} 19:00`,
  'Rec Center',
  'personal',
  null,
  30
);

// --- Tasks -----------------------------------------------------------
const insTask = db.prepare(
  `INSERT INTO tasks (title, due_date, priority, class_id, status, notes)
   VALUES (?,?,?,?,?,?)`
);
insTask.run('Submit CS 361 design doc', today, 'high', cs, 'open', null);
insTask.run('Read MATH 254 §14.3', today, 'med', math, 'open', null);
insTask.run('Lab 3 writeup', addDays(today, -2), 'high', sec, 'open', 'Overdue!');
insTask.run('Renew parking permit', addDays(today, 4), 'low', null, 'open', null);
insTask.run('Book flight home', addDays(today, 10), 'med', null, 'open', null);
insTask.run('Set up CTF box', addDays(today, -5), 'med', sec, 'done', null);

// --- Transactions (this month) --------------------------------------
const insTx = db.prepare(
  `INSERT INTO transactions (date, amount, type, category, note) VALUES (?,?,?,?,?)`
);
insTx.run(`${month}-01`, 1800, 'income', 'Income', 'Part-time job');
insTx.run(`${month}-01`, 950, 'expense', 'Rent', 'Monthly rent');
insTx.run(`${month}-03`, 82.4, 'expense', 'Groceries', 'Winco');
insTx.run(`${month}-06`, 14.25, 'expense', 'Dining', 'Lunch');
insTx.run(`${month}-08`, 45.0, 'expense', 'Transport', 'Gas');
insTx.run(`${month}-09`, 120.0, 'expense', 'Groceries', 'Costco run');
insTx.run(`${month}-10`, 9.5, 'expense', 'Dining', 'Coffee x3');
insTx.run(`${month}-11`, 60.0, 'expense', 'Entertainment', 'Concert ticket');
insTx.run(`${today}`, 22.0, 'expense', 'Dining', 'Takeout');

// --- Budgets (this month) -------------------------------------------
const insBudget = db.prepare(
  `INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)`
);
insBudget.run('Rent', month, 950);
insBudget.run('Groceries', month, 300);
insBudget.run('Dining', month, 120);
insBudget.run('Transport', month, 100);
insBudget.run('Entertainment', month, 80);

// --- Habits ----------------------------------------------------------
const insHabit = db.prepare(`INSERT INTO habits (name) VALUES (?)`);
const habitIds = ['Study 1h', 'Gym', 'Sleep 8h', 'Cert prep'].map(
  (n) => insHabit.run(n).lastInsertRowid
);
const insLog = db.prepare(
  `INSERT OR IGNORE INTO habit_logs (habit_id, date, done) VALUES (?,?,1)`
);
// Build a few streaks over the past 5 days.
for (let i = 1; i <= 5; i++) {
  const d = addDays(today, -i);
  insLog.run(habitIds[0], d); // Study — 5-day streak
  if (i <= 3) insLog.run(habitIds[1], d); // Gym — 3 days
  insLog.run(habitIds[2], d); // Sleep — 5-day streak
}
insLog.run(habitIds[0], today); // Study done today too

// --- Email template --------------------------------------------------
db.prepare(
  `INSERT INTO email_templates (name, subject, body) VALUES (?,?,?)`
).run(
  'Absence notice',
  'Absence — {class_name} on {date}',
  'Hi,\n\nI was unable to attend {class_name} on {date}. ' +
    'Please let me know if I missed anything I should follow up on.\n\nThank you,\n{my_name}'
);

// --- Generate occurrences across the whole term ----------------------
for (const c of db.prepare('SELECT id FROM classes').all()) {
  generateForClass(c.id);
}
for (const e of db.prepare('SELECT id FROM events').all()) {
  syncEventOccurrence(e.id);
}
// Simulate a couple of past-today meetings awaiting attendance confirmation,
// so the Today view's "pending attendance" panel has something to show.
db.prepare(
  `UPDATE occurrences SET attendance_status = 'pending'
    WHERE date = ? AND end_time IS NOT NULL AND end_time < ?
      AND attendance_status = 'upcoming'`
).run(today, now);

const counts = Object.fromEntries(
  TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n])
);
console.log('› Seeded sample data:', counts);
db.close();
