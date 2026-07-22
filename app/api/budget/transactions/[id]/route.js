import { db } from '@/backend/db';
import { removeActivity } from '@/backend/lib/activity';
import { noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM transactions WHERE id=?').run(id);
  removeActivity(`budget:budget.entry_logged:${id}`);
  return noContent();
}
