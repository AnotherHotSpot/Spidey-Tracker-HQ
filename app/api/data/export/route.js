import { db } from '@/backend/db';
import { tablesPresent } from '@/backend/lib/ics';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Full JSON export (downloadable).
export async function GET() {
  const dump = { app: 'HQ', version: 1, exported_at: new Date().toISOString(), tables: {} };
  for (const t of tablesPresent(db)) dump.tables[t] = db.prepare(`SELECT * FROM ${t}`).all();
  const stamp = new Date().toISOString().slice(0, 10);
  return json(dump, {
    headers: { 'content-disposition': `attachment; filename="hq-export-${stamp}.json"` },
  });
}
