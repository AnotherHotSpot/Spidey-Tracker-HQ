import { db } from '@/backend/db';
import { getFullResume } from '@/backend/lib/resume';
import { json, err } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Promote a version to master (the one the agent defaults to).
export async function POST(req, { params }) {
  const { id: raw } = await params;
  const id = Number(raw);
  if (!db.prepare('SELECT 1 FROM resumes WHERE id = ?').get(id)) {
    return err('unknown résumé', 404);
  }
  db.prepare('UPDATE resumes SET is_master = 0').run();
  db.prepare('UPDATE resumes SET is_master = 1 WHERE id = ?').run(id);
  return json(getFullResume(id));
}
