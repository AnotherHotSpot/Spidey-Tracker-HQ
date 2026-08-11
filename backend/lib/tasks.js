// Task business logic.
//
// Extracted from backend/routes/tasks.js during the Next.js migration: this
// code was never HTTP-specific, and backend/os/agent/tools.js has always
// imported spawnNextOccurrence from it so the agent's complete_task tool and
// the API share ONE repeat code path. That import cannot point at an Express
// router once the routers are gone, so the logic moves to where the rest of
// HQ's logic already lives.
import { db } from '../db.js';
import { dateStr, addDays } from './dates.js';
import { emit } from '../os/events.js';

export const FIELDS = [
  'title', 'due_date', 'priority', 'class_id', 'status', 'notes', 'reminder_lead', 'repeat',
];

const REPEATS = new Set(['daily', 'weekly', 'monthly']);
const PRIORITIES = new Set(['low', 'med', 'high']);
const STATUSES = new Set(['open', 'done']);

/**
 * Reject enum values the rest of HQ cannot act on. Without this a typo'd
 * `repeat: 'fortnightly'` was stored verbatim and then silently never
 * repeated — the task looked recurring in the UI and simply wasn't.
 * Returns an error string, or null when the input is fine.
 */
export function validateTask(input = {}) {
  if (input.repeat != null && input.repeat !== 'none' && !REPEATS.has(input.repeat)) {
    return `repeat must be one of none, ${[...REPEATS].join(', ')}`;
  }
  if (input.priority != null && input.priority !== '' && !PRIORITIES.has(input.priority)) {
    return `priority must be one of ${[...PRIORITIES].join(', ')}`;
  }
  if (input.status != null && input.status !== '' && !STATUSES.has(input.status)) {
    return `status must be one of ${[...STATUSES].join(', ')}`;
  }
  return null;
}

// Advance a due date ('YYYY-MM-DD' or 'YYYY-MM-DD HH:MM') by one repeat step.
function stepDue(due, repeat) {
  const date = due.slice(0, 10);
  const time = due.slice(10); // '' or ' HH:MM'
  if (repeat === 'daily') return addDays(date, 1) + time;
  if (repeat === 'weekly') return addDays(date, 7) + time;
  // monthly — clamp to the target month's length (Jan 31 -> Feb 28).
  const [y, m, d] = date.split('-').map(Number);
  const lastDay = new Date(y, m + 1, 0).getDate(); // day 0 of month+2 = end of month+1
  const next = new Date(y, m, Math.min(d, lastDay));
  return dateStr(next) + time;
}

/**
 * When a repeating task is completed, create its next occurrence (skipping past
 * dates so an overdue chore doesn't spawn another overdue copy).
 * Shared by the API and the HQ/OS agent's complete_task tool — one repeat code
 * path, deliberately.
 */
export function spawnNextOccurrence(task) {
  if (!REPEATS.has(task.repeat) || !task.due_date) return null;
  const today = dateStr();
  let next = stepDue(task.due_date, task.repeat);
  while (next.slice(0, 10) < today) next = stepDue(next, task.repeat);
  // class_id is part of the identity: two classes can both have a weekly
  // "Reading" due the same day, and they are not the same chore.
  const dupe = db
    .prepare(
      `SELECT 1 FROM tasks
        WHERE status = 'open' AND title = ? AND repeat = ? AND due_date = ?
          AND class_id IS ?`
    )
    .get(task.title, task.repeat, next, task.class_id ?? null);
  if (dupe) return null;
  const id = db
    .prepare(
      `INSERT INTO tasks (title, due_date, priority, class_id, notes, reminder_lead, repeat, spawned_from)
       VALUES (?,?,?,?,?,?,?,?)`
    )
    .run(
      task.title, next, task.priority, task.class_id, task.notes, task.reminder_lead, task.repeat,
      task.id ?? null
    )
    .lastInsertRowid;
  emit({
    source: 'tasks', kind: 'task.created', actor: 'system',
    ref: { type: 'task', id },
    payload: { title: task.title, due_date: next, repeat: task.repeat, spawned_from: task.id },
  });
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

/**
 * Undo of spawnNextOccurrence, for when a completion is taken back.
 *
 * Completing a repeating task creates its follow-up; reopening it used to
 * leave that follow-up behind, so an accidental tick-then-untick left TWO open
 * copies of the same chore on adjacent days. Only an untouched auto-spawn is
 * removed — still open, still linked, still carrying the same title — so a
 * follow-up the user has since renamed or worked on is never destroyed.
 */
export function unspawnNextOccurrence(task) {
  if (!task?.id) return null;
  const child = db
    .prepare(`SELECT * FROM tasks WHERE spawned_from = ? AND status = 'open' AND title = ?`)
    .get(task.id, task.title);
  if (!child) return null;
  db.prepare('DELETE FROM tasks WHERE id = ?').run(child.id);
  emit({
    source: 'tasks', kind: 'task.deleted', actor: 'system',
    ref: { type: 'task', id: child.id },
    payload: { title: child.title, due_date: child.due_date, reason: 'completion undone' },
  });
  return child;
}

export function normalize(body) {
  const out = {};
  for (const f of FIELDS) if (f in body) out[f] = body[f] === '' ? null : body[f];
  return out;
}

export const getTask = (id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);

export function listTasks({ status, class_id } = {}) {
  const where = [];
  const args = [];
  if (status) { where.push('t.status = ?'); args.push(status); }
  if (class_id) { where.push('t.class_id = ?'); args.push(class_id); }
  const sql =
    `SELECT t.*, c.name AS class_name FROM tasks t
       LEFT JOIN classes c ON c.id = t.class_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY t.status = 'done', COALESCE(t.due_date, '9999'), t.priority = 'high' DESC`;
  return db.prepare(sql).all(...args);
}

export function createTask(input) {
  const t = normalize(input);
  const cols = Object.keys(t);
  const id = db
    .prepare(`INSERT INTO tasks (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => t[k])).lastInsertRowid;
  emit({
    source: 'tasks', kind: 'task.created',
    ref: { type: 'task', id },
    payload: { title: t.title, due_date: t.due_date ?? null, priority: t.priority ?? 'med' },
  });
  return getTask(id);
}

export function deleteTask(id) {
  const cur = getTask(id);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  if (cur) {
    emit({
      source: 'tasks', kind: 'task.deleted',
      ref: { type: 'task', id: cur.id },
      payload: { title: cur.title, status: cur.status },
    });
  }
  return cur;
}
