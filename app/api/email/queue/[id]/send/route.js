import { markEmailSent } from '@/backend/lib/attendance';
import { json, err } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Mark as sent (the UI opens the draft in the user's own mail app).
export async function POST(req, { params }) {
  const { id } = await params;
  const row = markEmailSent(id);
  if (!row) return err('not found', 404);
  return json(row);
}
