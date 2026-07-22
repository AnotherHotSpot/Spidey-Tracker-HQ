import { db } from '@/backend/db';
import { json, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const rows = db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100').all();
  const unread = db.prepare('SELECT COUNT(*) n FROM notifications WHERE read = 0').get().n;
  return json({ unread, items: rows });
}

export async function DELETE() {
  db.prepare('DELETE FROM notifications').run();
  return noContent();
}
