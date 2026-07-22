// A literal dot in the segment: the endpoint really is /api/data/export.ics.
import { buildIcs } from '@/backend/lib/ics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(buildIcs(), {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': `attachment; filename="hq-calendar-${stamp}.ics"`,
    },
  });
}
