// DB-backed productivity tests — run against a throwaway SQLite file.
// HQ_DB must be set BEFORE db.js is imported, hence the dynamic imports.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-prod-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

const { db } = await import('../db.js');
const { recordActivity, removeActivity, removeActivityById, recordTaskDone, removeTaskDone,
  syncAttendanceActivity, refreshGoalStatuses } = await import('../lib/activity.js');
const { recomputeAll, computeSnapshot, summary, goalView, goalStreak } =
  await import('../lib/productivity.js');
const { createGoal, logProgress } = await import('../lib/goals.js');
const { runBackfill } = await import('../backfill-activity.js');
const { parseLocal } = await import('../lib/scoring.js');

const curView = (id) => goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(id));

after(() => {
  try { db.close(); } catch { /* ignore */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const eventCount = () => db.prepare('SELECT COUNT(*) n FROM activity_events').get().n;

// ---- idempotency ---------------------------------------------------------

test('completing a task twice produces exactly one task.completed event', () => {
  const t = { id: 9001, priority: 'high', title: 'write tests' };
  assert.ok(recordTaskDone(t), 'first completion logs');
  assert.equal(recordTaskDone(t), null, 'second completion is deduped');
  assert.equal(
    db.prepare(`SELECT COUNT(*) n FROM activity_events WHERE event_type='task.completed' AND entity_id=9001`).get().n,
    1
  );
});

test('reopening removes the event; re-completing logs exactly once again', () => {
  const t = { id: 9002, priority: 'med', title: 'flaky task' };
  recordTaskDone(t);
  assert.equal(removeTaskDone(9002), true);
  assert.ok(recordTaskDone(t), 're-completion after reopen logs again');
  assert.equal(
    db.prepare(`SELECT COUNT(*) n FROM activity_events WHERE entity_id=9002`).get().n,
    1
  );
});

test('attendance sync is idempotent and reversible', () => {
  db.prepare(
    `INSERT INTO occurrences (id, source_type, source_id, date, start_time, end_time, title, attendance_status)
     VALUES (7001, 'class', 1, '2026-07-08', '10:00', '11:30', 'CS Lecture', 'attended')`
  ).run();
  const occ = db.prepare('SELECT * FROM occurrences WHERE id=7001').get();
  const first = syncAttendanceActivity(occ, 'attended');
  assert.ok(first);
  assert.equal(first.duration_minutes, 90, 'duration from scheduled class length');
  assert.equal(syncAttendanceActivity(occ, 'attended'), null, 'deduped');
  syncAttendanceActivity(occ, 'missed'); // reversal deletes the event
  assert.equal(
    db.prepare(`SELECT COUNT(*) n FROM activity_events WHERE entity_id=7001 AND source='classes'`).get().n,
    0
  );
});

// ---- backfill --------------------------------------------------------------

test('backfill is idempotent: second run creates zero new events', () => {
  // Seed history the backfill walks.
  db.prepare(`INSERT INTO tasks (id, title, priority, status, completed_at) VALUES (1, 'old task', 'low', 'done', '2026-07-01T15:00:00.000Z')`).run();
  db.prepare(`INSERT INTO transactions (id, date, amount, type, category) VALUES (1, '2026-07-02', 12.5, 'expense', 'Dining')`).run();
  db.prepare(`INSERT INTO habits (id, name) VALUES (1, 'gym')`).run();
  db.prepare(`INSERT INTO habit_logs (habit_id, date, done) VALUES (1, '2026-07-03', 1)`).run();
  db.prepare(
    `INSERT INTO occurrences (id, source_type, source_id, date, start_time, end_time, title, attendance_status)
     VALUES (7002, 'class', 1, '2026-07-06', '09:00', '10:00', 'Networks', 'attended')`
  ).run();

  const before = eventCount();
  const r1 = runBackfill('2026-06-01');
  const afterFirst = eventCount();
  assert.ok(r1.created >= 4, `first run creates events (got ${r1.created})`);
  const r2 = runBackfill('2026-06-01');
  assert.equal(r2.created, 0, 'second run creates nothing');
  assert.equal(eventCount(), afterFirst, 'event count unchanged after re-run');
  assert.ok(afterFirst > before);
});

// ---- week boundaries at the DB level ---------------------------------------

test('Sun 23:30 and Mon 00:30 events land in different week snapshots', () => {
  recordActivity({
    source: 'manual', event_type: 'boundary.a',
    occurred_at: '2026-07-12 23:30:00', dedupe_key: 'test:boundary:a',
  });
  recordActivity({
    source: 'manual', event_type: 'boundary.b',
    occurred_at: '2026-07-13 00:30:00', dedupe_key: 'test:boundary:b',
  });
  const w1 = computeSnapshot('week', parseLocal('2026-07-12'));
  const w2 = computeSnapshot('week', parseLocal('2026-07-13'));
  assert.equal(w1.period_start, '2026-07-06');
  assert.equal(w2.period_start, '2026-07-13');
  const inWeek = (s, e) =>
    db.prepare(`SELECT COUNT(*) n FROM activity_events WHERE event_type LIKE 'boundary.%' AND occurred_at >= ? AND occurred_at < ?`)
      .get(`${s} 00:00:00`, `${e} 00:00:00`).n;
  assert.equal(inWeek('2026-07-06', '2026-07-13'), 1);
  assert.equal(inWeek('2026-07-13', '2026-07-20'), 1);
});

// ---- snapshots are disposable ----------------------------------------------

test('recompute is deterministic and snapshots are fully rebuildable', () => {
  recomputeAll();
  const strip = (r) => { const { computed_at, id, ...rest } = r; return rest; };
  const first = db.prepare('SELECT * FROM productivity_snapshots ORDER BY period_type, period_start').all().map(strip);
  assert.ok(first.length > 0, 'snapshots exist');

  // Nuke the cache entirely — acceptance #6.
  db.prepare('DELETE FROM productivity_snapshots').run();
  recomputeAll();
  const second = db.prepare('SELECT * FROM productivity_snapshots ORDER BY period_type, period_start').all().map(strip);
  assert.deepEqual(second, first, 'identical numbers after full rebuild');
});

// ---- summary sanity ----------------------------------------------------------

test('summary returns a well-formed momentum payload (bounded, no NaN/Infinity)', () => {
  const s = summary();
  assert.ok(['ok', 'new_baseline', 'no_data'].includes(s.status));
  // The headline is a bounded 0..100 index — null only when there is no data.
  assert.ok(
    s.index === null || (Number.isInteger(s.index) && s.index >= 0 && s.index <= 100),
    `index ${s.index} must be null or an integer in [0,100]`
  );
  if (s.status === 'ok') assert.ok(typeof s.label === 'string' && s.label.length > 0);
  assert.ok(Number.isFinite(s.this_week_score));
  assert.ok(Number.isFinite(s.streak_days));
  assert.ok(Array.isArray(s.spark));
  for (const v of s.spark) assert.ok(Number.isFinite(v));
});

// ---- goals: amount-based progress ------------------------------------------

test('logProgress adds amounts that accumulate; undo by id rolls one point back', () => {
  // A filter that matches no auto-tracked event, so `current` is purely the sum
  // of manual points — isolating this test from other events in the scratch DB.
  const g = createGoal({
    title: 'Read pages', target_value: 100, metric_type: 'count',
    cadence: 'weekly', source_filter: { event_types: ['reading.logged'] },
  });
  assert.equal(logProgress(g.id, { amount: 30 }).goal.current, 30);
  const second = logProgress(g.id, { amount: 20, note: 'chapter 3' });
  assert.equal(second.goal.current, 50, 'manual points sum');
  removeActivityById(second.event_id);
  assert.equal(curView(g.id).current, 30, 'removing one point subtracts only that amount');
});

test('set mode is percent-only and writes the latest value, not a sum', () => {
  const c = createGoal({ title: 'Count', target_value: 5, metric_type: 'count', source_filter: { sources: ['manual'] } });
  assert.match(logProgress(c.id, { amount: 3, mode: 'set' }).error, /percent/);

  const p = createGoal({ title: 'Thesis', target_value: 100, metric_type: 'percent', source_filter: { sources: ['manual'] } });
  assert.equal(logProgress(p.id, { amount: 40, mode: 'set' }).goal.current, 40);
  assert.equal(logProgress(p.id, { amount: 65, mode: 'set' }).goal.current, 65, 'latest set value wins');
});

// ---- goals: milestones, met, rollover, streak ------------------------------

test('crossing 50% fires a one-time milestone; hitting target promotes to met', () => {
  const g = createGoal({ title: 'Milestone', target_value: 10, metric_type: 'count', source_filter: { event_types: ['milestone.only'] } });
  logProgress(g.id, { amount: 6 }); // 60% → passes the 25 and 50 marks
  let row = db.prepare('SELECT milestone_pct, status FROM goals WHERE id = ?').get(g.id);
  assert.equal(row.milestone_pct, 50, 'highest crossed milestone recorded');
  assert.ok(
    db.prepare("SELECT COUNT(*) n FROM notifications WHERE ref_type='goal' AND ref_id=?").get(g.id).n >= 1,
    'a milestone notification was written'
  );
  // A second refresh must NOT re-fire the same milestone.
  const notifs = db.prepare("SELECT COUNT(*) n FROM notifications WHERE ref_type='goal' AND ref_id=?").get(g.id).n;
  refreshGoalStatuses();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE ref_type='goal' AND ref_id=?").get(g.id).n, notifs, 'milestone fires once');

  logProgress(g.id, { amount: 5 }); // 110% → met
  row = db.prepare('SELECT milestone_pct, status FROM goals WHERE id = ?').get(g.id);
  assert.equal(row.status, 'met');
  assert.equal(row.milestone_pct, 100);
});

test('a recurring goal banks its met period and re-arms into the next window', () => {
  const g = createGoal({
    title: 'Weekly gym', target_value: 3, metric_type: 'count', cadence: 'weekly',
    source_filter: { event_types: ['gym.session'] }, recurring: true,
    period_start: '2026-06-29', period_end: '2026-07-05', // a window already in the past
  });
  // Meeting it triggers refreshGoalStatuses, which closes the ended period + rolls.
  logProgress(g.id, { amount: 3, date: '2026-07-01' });

  const rolled = db.prepare('SELECT * FROM goals WHERE id = ?').get(g.id);
  assert.equal(rolled.status, 'active', 're-armed');
  assert.ok(rolled.period_start > '2026-06-29', 'advanced past the old window');
  assert.equal(rolled.milestone_pct, 0, 'milestone marker reset on roll');

  const periods = db.prepare('SELECT met, final_value FROM goal_periods WHERE goal_id = ?').all(g.id);
  assert.equal(periods.length, 1, 'one closed period banked');
  assert.equal(periods[0].met, 1);
  assert.equal(goalStreak(g.id, false), 1, 'the met period counts toward the streak');
});

test('a non-recurring goal whose period closed un-met becomes missed', () => {
  const g = createGoal({
    title: 'One-off', target_value: 5, metric_type: 'count', cadence: 'weekly',
    source_filter: { event_types: ['oneoff.only'] },
    period_start: '2026-06-29', period_end: '2026-07-05',
  });
  logProgress(g.id, { amount: 2, date: '2026-07-01' }); // under target when the window closes
  assert.equal(db.prepare('SELECT status FROM goals WHERE id = ?').get(g.id).status, 'missed');
  assert.equal(db.prepare('SELECT met FROM goal_periods WHERE goal_id = ?').get(g.id).met, 0);
});
