import { runTurn } from '@/backend/os/agent/kernel';
import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const input = await body(req);
  const utterance = (input?.message || '').trim();
  if (!utterance) return jsonControlPlane({ error: 'message required' }, { status: 400 });
  try {
    // llm_unavailable rides a 200 — the status field carries the semantics and
    // the UI renders the guidance instead of a raw HTTP error string.
    const result = await runTurn({ sessionId: input?.session_id, utterance });
    return jsonControlPlane(result);
  } catch (e) {
    console.error('[os/agent] turn failed:', e);
    return jsonControlPlane({ error: e.message }, { status: 500 });
  }
}
