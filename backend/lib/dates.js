// Local-time date helpers. All dates are stored as 'YYYY-MM-DD' strings and
// times as 'HH:MM' (24h), interpreted in the machine's local timezone.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function pad(n) {
  return String(n).padStart(2, '0');
}

/** 'YYYY-MM-DD' for a Date (default now), in local time. */
export function dateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'HH:MM' for a Date (default now), in local time. */
export function timeStr(d = new Date()) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 'YYYY-MM' month key. */
export function monthStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** 3-letter weekday code ('Mon', 'Tue', …) for a date string or Date. */
export function weekdayCode(dOrStr = new Date()) {
  const d = typeof dOrStr === 'string' ? parseDate(dOrStr) : dOrStr;
  return WEEKDAYS[d.getDay()];
}

/** Parse 'YYYY-MM-DD' into a local Date at midnight. */
export function parseDate(str) {
  const [y, m, day] = str.split('-').map(Number);
  return new Date(y, m - 1, day);
}

/** Add days to a 'YYYY-MM-DD' string, returning a new 'YYYY-MM-DD'. */
export function addDays(str, n) {
  const d = parseDate(str);
  d.setDate(d.getDate() + n);
  return dateStr(d);
}

/**
 * The half-open UTC instant range covering a span of LOCAL days.
 *
 * `tasks.completed_at` is written with `new Date().toISOString()`, i.e. UTC,
 * while every date the app reasons about ('YYYY-MM-DD' from `dateStr`) is
 * LOCAL. Comparing `substr(completed_at, 1, 10)` against those local dates is
 * therefore wrong by a day for anything completed after (24h − UTC offset)
 * local: at UTC−4, a task ticked at 21:00 on the 9th is stored as 01:00Z on the
 * 10th and counted on the wrong day at both ends of a week window.
 *
 * Returns `{ fromIso, toIso }` for `completed_at >= fromIso AND < toIso`.
 * Explicit bounds rather than SQLite's `'localtime'` modifier so the result
 * does not depend on the process's view of the timezone database.
 */
export function localDayRangeUtc(startYmd, endYmd = startYmd) {
  const from = parseDate(startYmd); // local midnight, start of the first day
  const to = parseDate(endYmd);
  to.setDate(to.getDate() + 1); // local midnight after the last day
  return { fromIso: from.toISOString(), toIso: to.toISOString() };
}

export { WEEKDAYS };
