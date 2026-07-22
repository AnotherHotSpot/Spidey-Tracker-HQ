import { db } from '@/backend/db';
import { noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM habits WHERE id = ?').run(id);
  return noContent();
}
