import { listEvents } from '@/backend/os/events';
import { jsonControlPlane, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The /os/events debugger feed. ?source= &kind= &actor= &ids= &session_id= &since= &limit= &offset=
export async function GET(req) {
  const p = q(req);
  return jsonControlPlane({
    events: listEvents({
      source: p.source,
      kind: p.kind,
      actor: p.actor,
      ids: p.ids,
      sessionId: p.session_id,
      since: p.since,
      limit: p.limit,
      offset: p.offset,
    }),
  });
}
