// Protocols: voice-activated modes. This route toggles the three SAFE
// protocols (Content, All Ears, Study) from the UI. The Deadman protocol is
// deliberately absent — it is voice-only, so no HTTP request (forged or not)
// can ever trigger a wipe. GET reports state including whether Deadman is armed
// in config, so the UI can show it as read-only.
import { protocolsView, setProtocol, setStudyPaused, skipStudyPhase } from '@/backend/os/protocols';
import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return jsonControlPlane(protocolsView());
}

export async function POST(req) {
  const { protocol, active, paused, skip } = await body(req);
  if (protocol === 'deadman') {
    return jsonControlPlane(
      { error: 'The Deadman protocol is voice-only and cannot be triggered over the API.' },
      { status: 403 }
    );
  }
  // { protocol: 'study', skip: true } ends the current phase now; { protocol:
  // 'study', paused: bool } pauses/resumes the countdown. Neither ends the
  // session (skipping the final phase completes it naturally).
  if (protocol === 'study' && skip === true) {
    try {
      const { view } = skipStudyPhase({ actor: 'user' });
      return jsonControlPlane(view);
    } catch (e) {
      return jsonControlPlane({ error: e.message }, { status: 400 });
    }
  }
  if (protocol === 'study' && typeof paused === 'boolean' && typeof active !== 'boolean') {
    try {
      const { view } = setStudyPaused(paused, { actor: 'user' });
      return jsonControlPlane(view);
    } catch (e) {
      return jsonControlPlane({ error: e.message }, { status: 400 });
    }
  }
  if (typeof active !== 'boolean') {
    return jsonControlPlane({ error: 'active: boolean required (or paused: boolean for study)' }, { status: 400 });
  }
  try {
    const { view } = setProtocol(protocol, active, { actor: 'user' });
    return jsonControlPlane(view);
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 400 });
  }
}
