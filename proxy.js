// Content Protocol: refuse writes while the screen is showing masked data.
//
// This has to run BEFORE the route handler, not inside it: by the time a
// handler could call json(), it has already written to SQLite. An edit form
// populated from a masked GET would otherwise save the fake values straight
// over the user's real data the moment the user hit save. Read-only is the
// only coherent meaning of "the screen is showing fake data".
//
// (Ported from the first half of content-mask.js:182-198; the body masking
// itself lives in lib/http.js#json, since a proxy cannot see a response body.)
//
// This is Next's `proxy` convention — what used to be `middleware`, renamed in
// 16.2 because "middleware" got confused with Express middleware. The rename
// suits HQ: a proxy always runs on the Node.js runtime and that is not
// configurable, and Node is exactly what this needs — it imports the real
// protocol state, which pulls in node:fs and ws. On Edge it could not run.
import { contentActive } from '@/backend/os/protocols';

export const config = {
  matcher: '/api/:path*'
};

const REFUSAL = {
  error:
    'Content Protocol is active — the data on screen is masked, so changes are blocked to protect your real data. Turn it off to edit.',
  content_protocol: true,
};

// Response.json() would send a bare `application/json`; Express sends
// `application/json; charset=utf-8`. lib/http#send guarantees that for route
// handlers, but this file stays dependency-light on purpose, so the header is
// spelled out here. The parity gate caught the mismatch.
export function proxy(req) {
  const { pathname } = req.nextUrl;
  // The control plane is never blocked — it is how the protocol gets turned
  // back OFF. (Express matched req.path against '/os' under the /api mount.)
  if (pathname.startsWith('/api/os')) return;
  if (!contentActive()) return;
  if (req.method === 'GET' || req.method === 'HEAD') return;
  return new Response(JSON.stringify(REFUSAL), {
    status: 409,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
