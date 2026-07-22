import { breakdown } from '@/backend/lib/productivity';
import { json, q } from '@/lib/http';
import { periodOf } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { period, start } = q(req);
  return json(breakdown(periodOf(period), start || null));
}
