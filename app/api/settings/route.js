import { db, setSetting } from '@/backend/db';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Settings that are safe to expose/edit from the UI.
const EDITABLE = new Set([
  'user_name', 'user_email', 'self_email', 'attendance_default_mode',
  'attendance_default_grace', 'reminders_enabled',
  'scanner_feeds', 'music_embeds', 'map_line_cats',
  'weather_location', 'weather_unit',
]);

export async function GET() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return json(out);
}

// Values that only mean something from a fixed set. A junk value here doesn't
// throw — it just quietly stops the feature working (a `weather_unit` of "kelvin"
// makes the Today widget render nothing and say nothing).
const ENUMS = {
  weather_unit: ['f', 'c'],
  reminders_enabled: ['0', '1'],
  attendance_default_mode: ['review', 'auto'],
};

export async function PATCH(req) {
  const input = await body(req);
  const unknown = Object.keys(input).filter((k) => !EDITABLE.has(k));
  // Unknown keys used to be dropped silently behind a 200 OK, so a typo'd
  // setting name looked exactly like a successful save.
  if (unknown.length) return err(`unknown or read-only setting${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`);

  for (const [k, allowed] of Object.entries(ENUMS)) {
    if (k in input && !allowed.includes(String(input[k]))) {
      return err(`${k} must be one of ${allowed.join(', ')}`);
    }
  }

  for (const [k, v] of Object.entries(input)) setSetting(k, v);
  return json({ ok: true });
}
