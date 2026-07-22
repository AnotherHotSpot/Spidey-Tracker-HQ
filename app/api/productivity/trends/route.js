import { trends } from '@/backend/lib/productivity';
import { json, q } from '@/lib/http';
import { periodOf } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { limit: rawLimit, period } = q(req);
  const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 12, 1), 60);
  return json(trends(periodOf(period), limit));
}
