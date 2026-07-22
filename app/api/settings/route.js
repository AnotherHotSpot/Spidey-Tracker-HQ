import { db, setSetting } from '@/backend/db';
import { json, body } from '@/lib/http';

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

export async function PATCH(req) {
  for (const [k, v] of Object.entries(await body(req))) {
    if (EDITABLE.has(k)) setSetting(k, v);
  }
  return json({ ok: true });
}
