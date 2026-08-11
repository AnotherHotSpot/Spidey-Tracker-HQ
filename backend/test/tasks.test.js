// Task repeat mechanics and input validation (backend/lib/tasks.js).
//
// The repeat path is shared by the API, the toggle route and the HQ/OS agent's
// complete_task tool, so a bug here shows up in three places at once. Every
// case below is a bug that shipped.
//
// Convention (see scoring.test.js / os.test.js): HQ_DB must point at a scratch
// file BEFORE anything imports db.js.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// Safe to import statically: dates.js is pure helpers, it never touches db.js
// (which must not load before HQ_DB is pointed at the scratch file above).
import { dateStr } from '../lib/dates.js';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-tasks-'));
process.env.HQ_DB = path.join(dir, 'tasks.db');

let db, T;

before(async () => {
  ({ db } = await import('../db.js'));
  T = await import('../lib/tasks.js');
});

beforeEach(() => {
  db.exec('DELETE FROM tasks');
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

const openTasks = () => db.prepare("SELECT * FROM tasks WHERE status = 'open' ORDER BY due_date").all();
const complete = (id) => {
  db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(id);
  return T.spawnNextOccurrence(T.getTask(id));
};
const reopen = (id) => {
  db.prepare("UPDATE tasks SET status = 'open' WHERE id = ?").run(id);
  return T.unspawnNextOccurrence(T.getTask(id));
};

// ---- validation ----------------------------------------------------------

test('validateTask accepts the real enum values and none/blank', () => {
  assert.equal(T.validateTask({ title: 'x' }), null);
  assert.equal(T.validateTask({ repeat: 'none' }), null);
  for (const repeat of ['daily', 'weekly', 'monthly']) {
    assert.equal(T.validateTask({ repeat }), null);
  }
  for (const priority of ['low', 'med', 'high']) {
    assert.equal(T.validateTask({ priority }), null);
  }
});

test('validateTask rejects an unknown repeat', () => {
  // Stored verbatim before this existed, which made the task LOOK recurring
  // while REPEATS never matched it — so it silently never repeated.
  assert.match(T.validateTask({ repeat: 'fortnightly' }), /repeat must be one of/);
});

test('validateTask rejects unknown priority and status', () => {
  assert.match(T.validateTask({ priority: 'urgent' }), /priority must be one of/);
  assert.match(T.validateTask({ status: 'maybe' }), /status must be one of/);
});

// ---- repeat stepping -----------------------------------------------------

test('a daily repeat spawns the next day', () => {
  const t = T.createTask({ title: 'Water plants', due_date: '2099-01-01', repeat: 'daily' });
  const next = complete(t.id);
  assert.equal(next.due_date, '2099-01-02');
});

test('a weekly repeat spawns seven days out and keeps the time of day', () => {
  const t = T.createTask({ title: 'Laundry', due_date: '2099-01-01 18:30', repeat: 'weekly' });
  assert.equal(complete(t.id).due_date, '2099-01-08 18:30');
});

test('a monthly repeat clamps to the shorter month', () => {
  // Jan 31 + 1 month must be Feb 28, not Mar 3.
  const t = T.createTask({ title: 'Rent', due_date: '2027-01-31', repeat: 'monthly' });
  assert.equal(complete(t.id).due_date, '2027-02-28');
});

test('an overdue repeating task skips past dates instead of spawning another overdue copy', () => {
  const t = T.createTask({ title: 'Vitamins', due_date: '2020-01-01', repeat: 'daily' });
  const next = complete(t.id);
  // LOCAL today, not toISOString() (UTC) — spawnNextOccurrence catches up to
  // dateStr(), so the UTC comparison failed every evening past (24h − offset)
  // local (at UTC−4: from 20:00, when UTC is already tomorrow). See dates.js.
  assert.ok(next.due_date.slice(0, 10) >= dateStr());
});

test('a non-repeating task spawns nothing', () => {
  const t = T.createTask({ title: 'One off', due_date: '2099-01-01', repeat: 'none' });
  assert.equal(complete(t.id), null);
  assert.equal(openTasks().length, 0);
});

test('a repeating task with no due date spawns nothing', () => {
  // There is nothing to step from — the UI now warns instead of pretending.
  const t = T.createTask({ title: 'Stretch', repeat: 'daily' });
  assert.equal(complete(t.id), null);
});

test('completing twice does not create a duplicate follow-up', () => {
  const t = T.createTask({ title: 'Dishes', due_date: '2099-01-01', repeat: 'daily' });
  complete(t.id);
  assert.equal(complete(t.id), null, 'the dupe guard must hold');
  assert.equal(openTasks().length, 1);
});

test('the same title in two classes is not treated as a duplicate', () => {
  // class_id is part of a chore's identity: two classes can both have a weekly
  // "Reading" due the same day and they are not the same task.
  // (tasks.class_id is a real FK, so the classes have to exist.)
  const mkClass = (name) =>
    db.prepare('INSERT INTO classes (name) VALUES (?)').run(name).lastInsertRowid;
  const c1 = mkClass('NET SEC');
  const c2 = mkClass('OS SEC');
  const a = T.createTask({ title: 'Reading', due_date: '2099-01-01', repeat: 'weekly', class_id: c1 });
  const b = T.createTask({ title: 'Reading', due_date: '2099-01-01', repeat: 'weekly', class_id: c2 });
  assert.ok(complete(a.id), 'first class spawns');
  assert.ok(complete(b.id), 'second class must ALSO spawn');
  assert.equal(openTasks().length, 2);
});

// ---- undoing a completion ------------------------------------------------

test('reopening a completed repeating task removes the follow-up it created', () => {
  // The bug: tick then untick left TWO open copies of the same chore on
  // adjacent days, and nothing in the UI explained where the second came from.
  const t = T.createTask({ title: 'Water plants', due_date: '2099-01-01', repeat: 'daily' });
  complete(t.id);
  assert.equal(openTasks().length, 1, 'the follow-up exists while the parent is done');

  reopen(t.id);
  const rows = openTasks();
  assert.equal(rows.length, 1, 'exactly one open copy after undoing');
  assert.equal(rows[0].id, t.id, 'and it is the original, not the spawn');
});

test('re-completing after an undo spawns the follow-up again', () => {
  const t = T.createTask({ title: 'Water plants', due_date: '2099-01-01', repeat: 'daily' });
  complete(t.id);
  reopen(t.id);
  const again = complete(t.id);
  assert.ok(again, 'the follow-up must come back');
  assert.equal(again.due_date, '2099-01-02');
});

test('a follow-up the user has renamed survives an undo', () => {
  // Only an untouched auto-spawn is safe to delete; a task someone has since
  // repurposed must never be destroyed by unticking its parent.
  const t = T.createTask({ title: 'Water plants', due_date: '2099-01-01', repeat: 'daily' });
  const child = complete(t.id);
  db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('Water plants AND repot', child.id);

  assert.equal(reopen(t.id), null, 'nothing is removed');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM tasks WHERE id = ?').get(child.id).c, 1);
});

test('reopening a non-repeating task is a no-op', () => {
  const t = T.createTask({ title: 'One off', due_date: '2099-01-01' });
  complete(t.id);
  assert.equal(reopen(t.id), null);
  assert.equal(openTasks().length, 1);
});

test('the follow-up records which task spawned it', () => {
  const t = T.createTask({ title: 'Trash', due_date: '2099-01-01', repeat: 'weekly' });
  const next = complete(t.id);
  assert.equal(next.spawned_from, t.id);
});
