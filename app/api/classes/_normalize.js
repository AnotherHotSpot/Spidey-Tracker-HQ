// Shared by app/api/classes/route.js and app/api/classes/[id]/route.js.
// (Only route.js files become routes, so a colocated module like this is not
// exposed as an endpoint.)
//
// Deliberately dependency-free so backend/test/classes.test.js can import it
// directly — none of the `@/` aliases resolve under plain `node --test`.
const FIELDS = [
  'name', 'location', 'days', 'start_time', 'end_time', 'term_start', 'term_end',
  'professor_name', 'professor_email', 'syllabus_link', 'notes', 'email_mode',
  'grace_minutes', 'attendance_recipient', 'custom_email', 'template_id', 'active',
];

export const DAY_CODES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const EMAIL_MODES = ['review', 'auto'];
const RECIPIENTS = ['professor', 'self', 'custom'];

export function normalize(input) {
  const out = {};
  for (const f of FIELDS) {
    if (f in input) out[f] = input[f] === '' ? null : input[f];
  }
  if (Array.isArray(out.days)) out.days = out.days.join(',');
  // The form's number inputs hand back strings; the columns are INTEGER.
  if (out.grace_minutes != null) out.grace_minutes = Number(out.grace_minutes) || 0;
  if (out.active != null) out.active = Number(out.active) ? 1 : 0;
  return out;
}

/**
 * Reject a schedule that cannot produce meetings, or that produces nonsense.
 *
 * All of these used to save happily and then generate ZERO occurrences (or, for
 * an inverted clock, occurrences that end before they start), with nothing
 * anywhere saying so — the class card simply showed an empty attendance record.
 *
 * PATCH bodies are partial, so callers must pass the MERGED class (existing
 * row + the patch), otherwise patching one end of a range can never be checked
 * against the other. Returns an error string, or null when the input is fine.
 */
export function validateClass(c = {}) {
  const days = Array.isArray(c.days) ? c.days : String(c.days || '').split(',').map((d) => d.trim()).filter(Boolean);
  const bad = days.filter((d) => !DAY_CODES.includes(d));
  if (bad.length) {
    return `unknown meeting day${bad.length > 1 ? 's' : ''} ${bad.join(', ')} — use ${DAY_CODES.join(', ')}`;
  }
  if (c.term_start && c.term_end && c.term_end < c.term_start) {
    return `term end ${c.term_end} is before term start ${c.term_start}`;
  }
  if (c.start_time && c.end_time && c.end_time <= c.start_time) {
    return `end time ${c.end_time} is not after start time ${c.start_time}`;
  }
  if (c.email_mode && !EMAIL_MODES.includes(c.email_mode)) {
    return `email_mode must be one of ${EMAIL_MODES.join(', ')}`;
  }
  if (c.attendance_recipient && !RECIPIENTS.includes(c.attendance_recipient)) {
    return `attendance_recipient must be one of ${RECIPIENTS.join(', ')}`;
  }
  return null;
}
