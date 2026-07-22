import path from 'node:path';
import { makeBackup } from '@/backend/lib/backup';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  const dest = makeBackup('manual');
  return json({ ok: true, file: dest ? path.basename(dest) : null });
}
