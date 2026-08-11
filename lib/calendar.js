// Time-grid geometry for the Calendar week/day views. Pure functions, kept out
// of the component so they can be unit-tested (backend/test/calendar.test.js) —
// the overlap layout in particular is easy to get subtly wrong and impossible
// to eyeball from a screenshot.
// Explicit extension: this module is imported both by the bundler and by
// plain Node ESM in backend/test/calendar.test.js, and Node will not guess it.
import { toMinutes } from './format.js';

/** Default visible window when nothing falls outside it. */
export const START_HOUR = 7;
export const END_HOUR = 22;

/**
 * End minute of an occurrence, defaulting to a 50-minute block.
 * An end time earlier than the start means it runs past midnight, so it rolls
 * into the next day instead of going negative.
 */
export function occEnd(o, start = toMinutes(o.start_time)) {
  if (!o.end_time) return start + 50;
  const e = toMinutes(o.end_time);
  return e > start ? e : e + 24 * 60;
}

/**
 * The hour window the grid must cover: the 7am–10pm default, widened to
 * include anything scheduled outside it. Without this an early or late event
 * was clamped to the top of the grid or drawn past the bottom of it.
 */
export function hourBounds(occurrences) {
  let min = START_HOUR * 60;
  let max = END_HOUR * 60;
  for (const o of occurrences) {
    if (!o.start_time) continue;
    const s = toMinutes(o.start_time);
    min = Math.min(min, s);
    max = Math.max(max, occEnd(o, s));
  }
  const startHour = Math.max(0, Math.floor(min / 60));
  return { startHour, endHour: Math.min(24, Math.max(Math.ceil(max / 60), startHour + 1)) };
}

/**
 * Side-by-side placement for overlapping blocks. Every block used to be drawn
 * full width, so a double-booking rendered as one event exactly on top of
 * another with no hint the second existed.
 *
 * Blocks are grouped into clusters of transitively-overlapping events; within a
 * cluster each block takes the first column whose last event has already ended,
 * and the cluster's column count decides how many ways the day splits.
 *
 * Returns `{ o, start, end, col, cols }` sorted by start time.
 */
export function layoutDay(occurrences) {
  const evs = occurrences
    .filter((o) => o.start_time)
    .map((o) => {
      const start = toMinutes(o.start_time);
      return { o, start, end: Math.max(start + 15, occEnd(o, start)) };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const out = [];
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    if (!cluster.length) return;
    const colEnds = [];
    for (const e of cluster) {
      let ci = colEnds.findIndex((end) => end <= e.start);
      if (ci < 0) { ci = colEnds.length; colEnds.push(0); }
      colEnds[ci] = e.end;
      e.col = ci;
    }
    for (const e of cluster) out.push({ ...e, cols: colEnds.length });
    cluster = [];
    clusterEnd = -1;
  };
  for (const e of evs) {
    if (cluster.length && e.start >= clusterEnd) flush();
    cluster.push(e);
    clusterEnd = Math.max(clusterEnd, e.end);
  }
  flush();
  return out;
}
