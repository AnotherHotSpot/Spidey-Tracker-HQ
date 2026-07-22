import { db } from '@/backend/db';
import { json } from '@/lib/http';
import { withContext } from '../_context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(
    withContext(
      db.prepare(`SELECT * FROM email_log WHERE status = 'queued' ORDER BY created_at DESC`).all()
    )
  );
}
