// Liveness probe. electron/main.js polls this to know the server is up before
// it opens the window, so it must answer before anything else is ready.
//
// It lived inline in backend/server.js rather than in a router, which is
// exactly why the parity gate caught it missing: the router sweep never saw it.
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json({ ok: true, app: 'HQ', time: new Date().toISOString() });
}
