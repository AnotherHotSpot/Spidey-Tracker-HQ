import { db } from '@/backend/db';
import { getFullResume, createResume } from '@/backend/lib/resume';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(
    db
      .prepare('SELECT id, label, is_master, updated_at, created_at FROM resumes ORDER BY is_master DESC, id')
      .all()
      .map((r) => ({ ...r, is_master: !!r.is_master }))
  );
}

export async function POST(req) {
  const input = await body(req);
  const r = createResume({ label: input?.label, isMaster: input?.is_master });
  if (r.error) return json(r, { status: 400 });
  return json(getFullResume(r.id), { status: 201 });
}
