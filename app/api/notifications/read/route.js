import { db } from '@/backend/db';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const b = await body(req);
  if (b?.id) db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(b.id);
  else db.prepare('UPDATE notifications SET read = 1').run();
  return json({ ok: true });
}
