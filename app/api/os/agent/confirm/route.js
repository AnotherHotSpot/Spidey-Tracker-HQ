import { resolveAction } from '@/backend/os/agent/kernel';
import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const { session_id, action_id, approve } = await body(req);
  if (!session_id || !action_id || typeof approve !== 'boolean') {
    return jsonControlPlane({ error: 'session_id, action_id, approve required' }, { status: 400 });
  }
  try {
    const result = await resolveAction({ sessionId: session_id, actionId: action_id, approve });
    return jsonControlPlane(result, { status: result.status === 'error' ? 410 : 200 });
  } catch (e) {
    console.error('[os/agent] confirm failed:', e);
    return jsonControlPlane({ error: e.message }, { status: 500 });
  }
}
