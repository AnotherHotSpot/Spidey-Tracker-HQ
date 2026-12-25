import os from 'node:os';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The LAN URL for opening HQ on another device (e.g. your phone). Mirrors
// server.js: HQ binds to HQ_HOST (default 127.0.0.1 = this machine only), so it
// is reachable over the local network only when HQ_HOST opens it. When
// HQ is loopback-only, or no external IPv4 exists, `lan` is null and the
// Settings "Open on your phone" hint says how to open it.
function lanIP() {
  for (const ifs of Object.values(os.networkInterfaces())) {
    for (const i of ifs || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return null;
}

export async function GET() {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HQ_HOST || '127.0.0.1';
  const onAllInterfaces = host === '0.0.0.0' || host === '::';
  const ip = onAllInterfaces ? lanIP() : null;
  return json({ lan: ip ? `http://${ip}:${port}` : null });
}
