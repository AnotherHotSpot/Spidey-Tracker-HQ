import { db } from '@/backend/db';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  db.prepare(`UPDATE email_log SET status = 'cancelled' WHERE id = ? AND status = 'queued'`).run(id);
  return json({ ok: true });
}
