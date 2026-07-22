// Score & period math — node --test (no framework, no DB).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  weightFor, scoreEvents, effortFactor, daySaturate, ewma, momentumIndex, labelFor,
  weekStart, periodRange, periodBounds, paceWindows, shiftPeriod, parseLocal, ymd, dt,
} from '../lib/scoring.js';

// ---- impact ladder -----------------------------------------------------

test('task weights scale by priority', () => {
  assert.equal(weightFor('task.completed', { priority: 'high' }), 2.0);
  assert.equal(weightFor('task.completed', { priority: 'med' }), 1.0);
  assert.equal(weightFor('task.completed', { priority: 'low' }), 0.5);
  assert.equal(weightFor('task.completed', {}), 1.0); // defaults to med
});

test('impact ladder ranks finishing work above mere logging', () => {
  assert.ok(weightFor('project.shipped') > weightFor('goal.met'));
  assert.ok(weightFor('goal.met') > weightFor('class.attended'));
  assert.ok(weightFor('class.attended') > weightFor('habit.checked'));
  assert.ok(weightFor('habit.checked') > weightFor('budget.entry_logged'));
});

test('unknown event types get default weight 1.0', () => {
  assert.equal(weightFor('something.new'), 1.0);
});

// ---- output = impact × effort (no source multiplier) -------------------

test('score sums genuine output; no durations → just Σ weight', () => {
  const rows = [{ weight: 1.0 }, { weight: 5.0 }, { weight: 1.2 }];
  assert.equal(scoreEvents(rows), 7.2);
  assert.equal(scoreEvents([{ weight: 2 }]), 2);
  assert.equal(scoreEvents([]), 0);
});

test('effort factor rewards longer sessions with diminishing returns', () => {
  assert.equal(effortFactor(0), 1);
  assert.equal(effortFactor(), 1); // unknown duration → no bonus
  const f45 = effortFactor(45), f90 = effortFactor(90);
  assert.ok(f45 > 1 && f90 > f45, 'monotonic increasing');
  assert.ok((f90 - 1) < 2 * (f45 - 1), 'concave: doubling time under-doubles the bonus');
  assert.ok(
    scoreEvents([{ weight: 1, duration_minutes: 90 }]) > scoreEvents([{ weight: 1 }]),
    'a 90-min block outscores a bare checkbox of equal impact'
  );
});

test('within-day saturation is concave (anti task-spam)', () => {
  assert.equal(daySaturate(0), 0);
  assert.ok(daySaturate(6) > daySaturate(3) && daySaturate(30) > daySaturate(6), 'monotonic');
  assert.ok(
    (daySaturate(6) - daySaturate(3)) > (daySaturate(30) - daySaturate(27)),
    'the 10th trivial task adds less than the 2nd'
  );
});

// ---- EWMA baselines ----------------------------------------------------

test('ewma of a flat series is that constant (seeded at the mean)', () => {
  assert.equal(Math.round(ewma([4, 4, 4, 4, 4], 5) * 1000) / 1000, 4);
});

test('a shorter half-life reacts faster to a recent spike', () => {
  const series = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10];
  assert.ok(ewma(series, 3) > ewma(series, 21), 'acute reads the spike more than chronic');
});

test('ewma trace returns the whole smoothed curve', () => {
  const trace = ewma([1, 2, 3, 4], 5, { trace: true });
  assert.equal(trace.length, 4);
  for (const v of trace) assert.ok(Number.isFinite(v));
});

// ---- momentum index: bounded, self-relative, un-explodable -------------

test('index is 50 at baseline and bounded 0..100', () => {
  assert.equal(momentumIndex(5, 5).index, 50);
  const hi = momentumIndex(50, 5), lo = momentumIndex(5, 50);
  assert.ok(hi.index > 50 && hi.index <= 100);
  assert.ok(lo.index < 50 && lo.index >= 0);
});

test('a near-zero baseline no longer explodes (the +1087.5% regression)', () => {
  // Old raw ratio: (9.5 − 0.8) / 0.8 = +1087.5%. New: a bounded dial reading.
  const { index } = momentumIndex(9.5, 0.8);
  assert.ok(index > 50 && index <= 100, `index ${index} stays on the 0..100 dial`);
});

test('index never leaves 0..100 for any acute/chronic pair', () => {
  for (const a of [0, 0.01, 1, 5, 50, 500, 5000]) {
    for (const c of [0, 0.01, 1, 5, 50, 500]) {
      const { index } = momentumIndex(a, c);
      assert.ok(index >= 0 && index <= 100, `${a}/${c} → ${index}`);
    }
  }
});

test('momentum is symmetric on the log scale', () => {
  const up = momentumIndex(20, 10).momentum;   // doubling
  const down = momentumIndex(10, 20).momentum;  // halving
  assert.ok(Math.abs(up + down) < 1e-9, 'ln(2) and ln(½) cancel');
});

test('idle (acute ≈ 0) always reads Resting, and labels climb with the index', () => {
  assert.equal(momentumIndex(0, 5).label, 'Resting');
  assert.equal(labelFor(50), 'Steady');
  assert.equal(labelFor(70), 'Building');
  assert.equal(labelFor(85), 'Peaking');
});

// ---- week boundaries (Monday start, local time) ------------------------

test('Sunday 23:30 and Monday 00:30 land in different weeks', () => {
  // 2026-07-12 is a Sunday; 2026-07-13 is a Monday.
  const sun = periodRange('week', parseLocal('2026-07-12 23:30:00'));
  const mon = periodRange('week', parseLocal('2026-07-13 00:30:00'));
  assert.equal(sun.start, '2026-07-06');
  assert.equal(sun.end, '2026-07-12');
  assert.equal(mon.start, '2026-07-13');
  assert.equal(mon.end, '2026-07-19');
  assert.notEqual(sun.start, mon.start);
});

test('weekStart is always a Monday at local midnight', () => {
  for (const d of ['2026-07-13', '2026-07-15', '2026-07-19', '2026-01-01', '2026-12-31']) {
    const ws = weekStart(parseLocal(d));
    assert.equal(ws.getDay(), 1, `${d} → ${ymd(ws)} should be Monday`);
    assert.equal(ws.getHours(), 0);
  }
});

test('month and year ranges', () => {
  assert.deepEqual(periodRange('month', parseLocal('2026-02-10')), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(periodRange('year', parseLocal('2026-06-06')), { start: '2026-01-01', end: '2026-12-31' });
});

test('periodBounds are half-open [start 00:00, next-day 00:00)', () => {
  const b = periodBounds('week', parseLocal('2026-07-15'));
  assert.equal(b.startDT, '2026-07-13 00:00:00');
  assert.equal(b.endDT, '2026-07-20 00:00:00');
  // string comparison works for local-format datetimes
  assert.ok('2026-07-19 23:59:59' < b.endDT);
  assert.ok('2026-07-20 00:00:00' >= b.endDT);
});

test('shiftPeriod steps weeks/months/years', () => {
  assert.equal(shiftPeriod('week', '2026-07-13', -1).start, '2026-07-06');
  assert.equal(shiftPeriod('month', '2026-01-01', 1).start, '2026-02-01');
  assert.equal(shiftPeriod('year', '2026-01-01', -2).start, '2024-01-01');
});

// ---- pace comparison ----------------------------------------------------

test('pace windows compare like-for-like elapsed time', () => {
  // Wednesday 2026-07-15 14:30 — 2.604 days into the week.
  const [thisWin, lastWin] = paceWindows(parseLocal('2026-07-15 14:30:00'));
  assert.equal(thisWin.startDT, '2026-07-13 00:00:00');
  assert.equal(thisWin.endDT, '2026-07-15 14:30:00');
  assert.equal(lastWin.startDT, '2026-07-06 00:00:00');
  assert.equal(lastWin.endDT, '2026-07-08 14:30:00'); // same weekday+time offset
});

test('pace windows at Monday 00:30 cover only 30 minutes each', () => {
  const [thisWin, lastWin] = paceWindows(parseLocal('2026-07-13 00:30:00'));
  assert.equal(thisWin.startDT, '2026-07-13 00:00:00');
  assert.equal(thisWin.endDT, '2026-07-13 00:30:00');
  assert.equal(lastWin.startDT, '2026-07-06 00:00:00');
  assert.equal(lastWin.endDT, '2026-07-06 00:30:00');
});

test('dt/parseLocal round-trip', () => {
  const s = '2026-07-13 09:05:07';
  assert.equal(dt(parseLocal(s)), s);
});
