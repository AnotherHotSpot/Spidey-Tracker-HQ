// What the timing log (trace.js) writes down about a conversation: what happened, when,
// and how long it took. Never what was said.
//
// Text stays only under a name in KEEP, whose values HQ or the SDK chose. Any other text
// becomes its length, and anything else but a number or a flag is left out. So a new
// field is safe before anybody thinks about it.
const KEEP = new Set([
  'tool', 'access', 'reason', 'status', 'decision', 'behavior', 'protocol', 'action', 'stop_reason', 'subtype',
  'model', 'provider', 'lane', 'effort', 'expertise', 'persona', 'engine', 'after', 'note', 'id',
]);

/** An error text, up to its status code. What follows "returned HTTP 500:" was written
 *  by the other server, and it can quote the message it was sent. */
export const untilStatus = (text) => String(text).replace(/(\b[45]\d\d\b\)?[.:]?).*/s, '$1');

export function wordless(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (KEEP.has(k) || v == null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = k === 'error' ? untilStatus(v) : `${v.length} characters`;
  }
  return out;
}
