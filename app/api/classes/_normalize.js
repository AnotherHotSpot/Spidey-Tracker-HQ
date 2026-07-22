// Shared by app/api/classes/route.js and app/api/classes/[id]/route.js.
// (Only route.js files become routes, so a colocated module like this is not
// exposed as an endpoint.)
const FIELDS = [
  'name', 'location', 'days', 'start_time', 'end_time', 'term_start', 'term_end',
  'professor_name', 'professor_email', 'syllabus_link', 'notes', 'email_mode',
  'grace_minutes', 'attendance_recipient', 'custom_email', 'template_id', 'active',
];

export function normalize(input) {
  const out = {};
  for (const f of FIELDS) {
    if (f in input) out[f] = input[f] === '' ? null : input[f];
  }
  if (Array.isArray(out.days)) out.days = out.days.join(',');
  return out;
}
