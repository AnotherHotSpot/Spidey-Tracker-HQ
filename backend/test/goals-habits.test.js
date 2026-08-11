// Goal validation + habit streaks.
//
// The goal engine is shared by the Goals page and the Jarvis agent tools, so a
// value the engine can't act on breaks both at once — and always silently:
// a bad cadence rolls the goal weekly whatever it claims, and a status outside
// the four known ones drops the goal out of refreshGoalStatuses entirely, so
// it never advances, never rolls and never completes while still looking live.
//
// Convention (see scoring.test.js / os.test.js): HQ_DB must point at a scratch
// file BEFORE anything imports db.js.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-goals-'));
process.env.HQ_DB = path.join(dir, 'goals.db');

let db, G, streakMod;

before(async () => {
  ({ db } = await import('../db.js'));
  G = await import('../lib/goals.js');
  streakMod = await import('../lib/habits.js');
});

beforeEach(() => {
  db.exec('DELETE FROM goals');
  db.exec('DELETE FROM habit_logs');
  db.exec('DELETE FROM habits');
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

// ---- goal validation -----------------------------------------------------

test('a well-formed goal validates', () => {
  assert.equal(G.validateGoal({ cadence: 'monthly', metric_type: 'minutes', target_value: 120 }), null);
});

test('an unknown cadence is rejected', () => {
  // Stored verbatim by updateGoal before this; rollOrFinalize then falls back
  // to weekly, so a "fortnightly" goal quietly rolled every week.
  assert.match(G.validateGoal({ cadence: 'fortnightly' }), /cadence must be one of/);
});

test('an unknown metric_type is rejected', () => {
  assert.match(G.validateGoal({ metric_type: 'bananas' }), /metric_type must be one of/);
});

test('an unknown status is rejected', () => {
  // refreshGoalStatuses only selects status IN ('active','met'). Anything else
  // freezes the goal out of the engine permanently.
  assert.match(G.validateGoal({ status: 'vibing' }), /status must be one of/);
  for (const status of ['active', 'met', 'missed', 'archived']) {
    assert.equal(G.validateGoal({ status }), null);
  }
});

test('a non-numeric target is rejected rather than silently becoming 1', () => {
  // `Number('abc') || 1` turned a typo into a target of 1 — a goal that is
  // already met the moment it is created.
  assert.match(G.validateGoal({ target_value: 'abc' }), /is not a number/);
});

test('a zero or negative target is rejected', () => {
  assert.match(G.validateGoal({ target_value: 0 }), /greater than zero/);
  assert.match(G.validateGoal({ target_value: -5 }), /greater than zero/);
});

test('a backwards period is rejected', () => {
  assert.match(
    G.validateGoal({ period_start: '2026-12-01', period_end: '2026-01-01' }),
    /period end .* is before period start/
  );
});

// ---- create / update -----------------------------------------------------

test('createGoal rejects junk instead of coercing it', () => {
  assert.match(G.createGoal({ title: 'X', target_value: 'abc' }).error, /is not a number/);
  assert.match(G.createGoal({ title: 'X', cadence: 'fortnightly' }).error, /cadence must be one of/);
});

test('createGoal still defaults an absent cadence, metric and target', () => {
  const g = G.createGoal({ title: 'Read papers' });
  assert.equal(g.cadence, 'weekly');
  assert.equal(g.metric_type, 'count');
  assert.equal(g.target_value, 1);
  assert.ok(g.period_start && g.period_end, 'the period window is filled from the cadence');
});

test('updateGoal now rejects what it used to store verbatim', () => {
  const g = G.createGoal({ title: 'Read papers', cadence: 'monthly', target_value: 10 });
  assert.match(G.updateGoal(g.id, { cadence: 'fortnightly' }).error, /cadence must be one of/);
  assert.match(G.updateGoal(g.id, { metric_type: 'bananas' }).error, /metric_type must be one of/);
  assert.match(G.updateGoal(g.id, { status: 'vibing' }).error, /status must be one of/);
  assert.match(G.updateGoal(g.id, { target_value: -1 }).error, /greater than zero/);

  const after = db.prepare('SELECT * FROM goals WHERE id = ?').get(g.id);
  assert.equal(after.cadence, 'monthly', 'a rejected patch must not have partially applied');
  assert.equal(after.metric_type, 'count');
  assert.equal(after.status, 'active');
});

test('updateGoal validates the merged row, not just the patch', () => {
  // Moving one end of the period has to be checked against the other end,
  // which the partial body does not contain.
  const g = G.createGoal({ title: 'X', period_start: '2026-09-01', period_end: '2026-09-30' });
  assert.match(G.updateGoal(g.id, { period_end: '2026-01-01' }).error, /before period start/);
  assert.ok(!G.updateGoal(g.id, { period_end: '2026-10-31' }).error, 'a legal move still works');
});

test('a pre-existing bad value does not lock the goal against editing', () => {
  // The validator is retrofitted onto live data. If it checked the whole
  // merged row, one legacy bad cadence would block every future patch —
  // including the patch that would fix it.
  const g = G.createGoal({ title: 'Legacy', cadence: 'weekly' });
  db.prepare("UPDATE goals SET cadence = 'fortnightly' WHERE id = ?").run(g.id); // simulate old data

  const renamed = G.updateGoal(g.id, { title: 'Still editable' });
  assert.ok(!renamed.error, 'an unrelated field must still be patchable');
  assert.equal(renamed.title, 'Still editable');

  const fixed = G.updateGoal(g.id, { cadence: 'monthly' });
  assert.ok(!fixed.error, 'and the bad field must be fixable');
  assert.equal(fixed.cadence, 'monthly');
});

test('a legitimate update still applies', () => {
  const g = G.createGoal({ title: 'X', target_value: 5 });
  const out = G.updateGoal(g.id, { title: 'Y', target_value: 20, cadence: 'yearly' });
  assert.equal(out.title, 'Y');
  assert.equal(out.target_value, 20);
  assert.equal(out.cadence, 'yearly');
});

// ---- habit streaks -------------------------------------------------------

const mkHabit = (name = 'Study') =>
  db.prepare('INSERT INTO habits (name) VALUES (?)').run(name).lastInsertRowid;
const log = (habitId, date) =>
  db.prepare('INSERT OR IGNORE INTO habit_logs (habit_id, date, done) VALUES (?,?,1)').run(habitId, date);
const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test('a habit with no logs has a zero streak', () => {
  assert.equal(streakMod.streak(mkHabit()), 0);
});

test('a run ending today counts today', () => {
  const h = mkHabit();
  [0, 1, 2].forEach((n) => log(h, daysAgo(n)));
  assert.equal(streakMod.streak(h), 3);
});

test('a run ending yesterday still counts — today just is not logged YET', () => {
  const h = mkHabit();
  [1, 2, 3].forEach((n) => log(h, daysAgo(n)));
  assert.equal(streakMod.streak(h), 3);
});

test('a gap ends the streak', () => {
  const h = mkHabit();
  [0, 1, 3, 4, 5].forEach((n) => log(h, daysAgo(n)));
  assert.equal(streakMod.streak(h), 2, 'the run stops at the missing day');
});

test('a run that ended two days ago is over', () => {
  const h = mkHabit();
  [2, 3, 4].forEach((n) => log(h, daysAgo(n)));
  assert.equal(streakMod.streak(h), 0);
});

test('streaks are per habit', () => {
  const a = mkHabit('A');
  const b = mkHabit('B');
  [0, 1, 2].forEach((n) => log(a, daysAgo(n)));
  log(b, daysAgo(0));
  assert.equal(streakMod.streak(a), 3);
  assert.equal(streakMod.streak(b), 1);
});
