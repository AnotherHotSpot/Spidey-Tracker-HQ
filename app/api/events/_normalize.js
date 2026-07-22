// Shared by app/api/events/route.js and app/api/events/[id]/route.js.
const FIELDS = [
  'title', 'datetime_start', 'datetime_end', 'location', 'category', 'notes',
  'reminder_lead',
];

export function normalize(input) {
  const out = {};
  for (const f of FIELDS) {
    if (f in input) out[f] = input[f] === '' ? null : input[f];
  }
  return out;
}
