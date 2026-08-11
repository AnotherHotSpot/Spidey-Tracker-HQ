// GET /api/os/trace — the latency trace (backend/os/trace.js) over HTTP.
//
// Same content as data/trace/voice-latency.json, served live from the in-memory
// ring buffer so it can be polled while a turn is still in flight (running
// turns appear under `running`, with open spans carrying dur_ms null).
//
// ?turn=T0007 returns one turn's full timeline; ?stats=1 returns just the
// percentile roll-up, for when the full events list is more than you want.
import { readTrace, traceEnabled, traceFile } from '@/backend/os/trace';
import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { searchParams } = new URL(req.url);
  const snap = readTrace();
  const base = { ok: true, enabled: traceEnabled(), file: traceFile() };

  const id = searchParams.get('turn');
  if (id) {
    const turn = [...snap.running, ...snap.turns].find((t) => t.id === id);
    if (!turn) return jsonControlPlane({ ok: false, error: `No trace ${id} retained.` }, { status: 404 });
    return jsonControlPlane({ ...base, turn });
  }
  if (searchParams.get('stats')) {
    return jsonControlPlane({ ...base, updated_at: snap.updated_at, stats: snap.stats });
  }
  return jsonControlPlane({ ...base, ...snap });
}
