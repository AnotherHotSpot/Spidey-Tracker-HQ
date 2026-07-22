import { db } from '@/backend/db';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Combined interaction timeline across everyone (for the People "Timeline" view).
export async function GET() {
  return json(
    db
      .prepare(
        `SELECT i.id, i.person_id, i.date, i.kind, i.body, i.created_at, p.name AS person_name
           FROM interactions i JOIN people p ON p.id = i.person_id
          ORDER BY COALESCE(i.date, i.created_at) DESC, i.id DESC LIMIT 300`
      )
      .all()
  );
}
