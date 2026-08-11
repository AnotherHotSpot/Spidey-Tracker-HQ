export function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const ampm = h >= 12 ? 'pm' : 'am';
  const hr = h % 12 || 12;
  return `${hr}:${String(m).padStart(2, '0')}${ampm}`;
}

/**
 * Currency for display. Two things this gets right that the naive version did
 * not: a negative renders as -$12.50 rather than $-12.50 (the Budget "Net"
 * tile is explicitly styled for negatives, so it showed the broken form every
 * time you overspent), and a non-numeric value renders as $0.00 instead of
 * the literal "$NaN".
 */
export function money(n) {
  const num = Number(n);
  const safe = Number.isFinite(num) ? num : 0;
  const body = Math.abs(safe).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${safe < 0 ? '-' : ''}$${body}`;
}

export const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEK_FULL = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];
export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export function pad(n) {
  return String(n).padStart(2, '0');
}

/** Date -> 'YYYY-MM-DD' (local). */
export function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'YYYY-MM-DD' -> local Date at midnight. */
export function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

export function today() {
  return ymd(new Date());
}

/** Minutes since midnight for 'HH:MM'. */
export function toMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
