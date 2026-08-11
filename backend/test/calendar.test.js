// Calendar time-grid geometry (lib/calendar.js). These are the parts of the
// week/day view that are impossible to eyeball: overlap columns, the widened
// hour window, and overnight spans. Each test below is a bug that shipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occEnd, hourBounds, layoutDay, START_HOUR, END_HOUR } from '../../lib/calendar.js';

const at = (start_time, end_time, title = start_time) => ({ title, start_time, end_time });

test('occEnd defaults to a 50-minute block when no end time is set', () => {
  assert.equal(occEnd(at('09:00', null)), 9 * 60 + 50);
});

test('occEnd rolls an end-before-start into the next day instead of going negative', () => {
  // 23:00 -> 02:00 is a three-hour overnight shift, not a -21 hour block.
  assert.equal(occEnd(at('23:00', '02:00')), 26 * 60);
  assert.equal(occEnd(at('23:00', '02:00')) - 23 * 60, 180);
});

test('hourBounds keeps the 7am–10pm default when everything fits inside it', () => {
  const { startHour, endHour } = hourBounds([at('09:00', '10:00'), at('17:00', '18:00')]);
  assert.equal(startHour, START_HOUR);
  assert.equal(endHour, END_HOUR);
});

test('hourBounds widens for events outside the default window', () => {
  // A 5:30am start used to be clamped to the 7am gridline, silently showing
  // the wrong time; an 11pm start was drawn past the bottom of the grid.
  const { startHour, endHour } = hourBounds([at('05:30', '06:30'), at('23:00', '23:45')]);
  assert.equal(startHour, 5);
  assert.equal(endHour, 24);
});

test('hourBounds never exceeds midnight and always spans at least an hour', () => {
  const { startHour, endHour } = hourBounds([at('23:30', '02:00')]);
  assert.equal(endHour, 24);
  assert.ok(endHour > startHour);
});

test('hourBounds ignores all-day occurrences', () => {
  const { startHour, endHour } = hourBounds([at(null, null), at('09:00', '10:00')]);
  assert.equal(startHour, START_HOUR);
  assert.equal(endHour, END_HOUR);
});

test('layoutDay drops all-day occurrences — they belong in the all-day row', () => {
  assert.equal(layoutDay([at(null, null), at('09:00', '10:00')]).length, 1);
});

test('non-overlapping events each take the full width', () => {
  const out = layoutDay([at('09:00', '10:00'), at('11:00', '12:00')]);
  assert.deepEqual(out.map((b) => [b.col, b.cols]), [[0, 1], [0, 1]]);
});

test('back-to-back events do not count as overlapping', () => {
  // 10:00 ends exactly as 10:00 begins — sharing a boundary is not a clash.
  const out = layoutDay([at('09:00', '10:00'), at('10:00', '11:00')]);
  assert.deepEqual(out.map((b) => b.cols), [1, 1]);
});

test('a triple booking splits the day column three ways', () => {
  const out = layoutDay([
    at('09:00', '10:00', 'standup'),
    at('09:30', '10:30', 'review'),
    at('09:45', '10:15', 'one-on-one'),
  ]);
  assert.deepEqual(out.map((b) => b.o.title), ['standup', 'review', 'one-on-one']);
  assert.deepEqual(out.map((b) => b.col), [0, 1, 2]);
  assert.ok(out.every((b) => b.cols === 3), 'every block in the cluster shares the column count');
});

test('a freed column is reused rather than widening the whole cluster', () => {
  // C starts after A ends, so it drops back into A's column: 2 columns, not 3.
  const out = layoutDay([
    at('09:00', '10:00', 'A'),
    at('09:30', '11:30', 'B'),
    at('10:00', '11:00', 'C'),
  ]);
  const byTitle = Object.fromEntries(out.map((b) => [b.o.title, b]));
  assert.equal(byTitle.C.col, byTitle.A.col);
  assert.ok(out.every((b) => b.cols === 2));
});

test('separate clusters are laid out independently', () => {
  const out = layoutDay([
    at('09:00', '10:00'), at('09:15', '10:15'), // morning pair
    at('15:00', '16:00'),                        // lone afternoon event
  ]);
  assert.deepEqual(out.map((b) => b.cols), [2, 2, 1]);
});

test('a zero-length event still gets a clickable minimum height', () => {
  const [b] = layoutDay([at('09:00', '09:00')]);
  assert.ok(b.end - b.start >= 15);
});
