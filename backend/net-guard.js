// Network guard — the defense HQ lacked: it stops a web page the user happens
// to be visiting from reaching this server, and stops a cross-origin WebSocket
// or a DNS-rebinding read. It does NOT add a login; HQ stays a single-user
// local app. It only enforces that requests come from HQ's own origins.
//
// The whole rule, applied to every HTTP request and every WS upgrade:
//
//     the Host header's hostname must be one of ours,
//     AND (there is no Origin header, or its hostname is one of ours).
//
// (Requests for /api/ pass one more arm, guardApi() below, for the plain GETs
// that carry no Origin at all.)
//
// Why that one rule covers three attacks:
//
//   • CSRF — a POST from evil.com carries `Origin: https://evil.com` (browsers
//     always send Origin on unsafe methods and on all cross-origin requests).
//     Its hostname isn't ours → blocked. Same-origin app requests send our own
//     Origin → allowed. `body()` parsing JSON regardless of content-type (so a
//     "simple" no-preflight POST still reaches a handler) no longer matters,
//     because the request is refused before the handler runs.
//   • DNS rebinding — evil.com rebinds to 127.0.0.1, then its page fetches our
//     API "same-origin". A same-origin GET may omit Origin, but the browser
//     still sends `Host: evil.com` (the name in the address bar) → hostname
//     isn't ours → blocked. A rebinding fetch that does send Origin: evil.com
//     is blocked on the Origin arm too.
//   • Cross-origin WebSocket — browsers do NOT apply the same-origin policy to
//     WS handshakes; the server must check Origin itself. Same rule, same block.
//
// Why it doesn't break real use: localhost, 127.0.0.1, and every one of this
// machine's own LAN IPs are "ours" — so the phone hitting http://192.168.x.y
// works unchanged. Non-browser clients (curl, tests, the health probe) send no
// Origin and a localhost Host, so they pass. Extra names (a Tailscale host, a
// LAN hostname) can be added with HQ_ALLOWED_HOSTS.
//
// What it is NOT: it is not authentication. A deliberate non-browser client on
// the LAN can still forge a valid Host header. Scoping LAN exposure is the bind
// address's job (HQ_HOST) — see server.js. This guard's job is the browser
// attack surface, which is the one that needs only a visited page.
import os from 'node:os';

// Literal hostnames that always mean "this machine".
const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];

let cached = null;
let cachedAt = 0;
const ALLOWLIST_TTL_MS = 60_000; // LAN IPs can change (new Wi-Fi); refresh hourly-ish

/** The set of hostnames considered "ours": loopback + this host's IPs + env. */
export function currentAllowlist(now = Date.now()) {
  if (cached && now - cachedAt < ALLOWLIST_TTL_MS) return cached;
  const set = new Set(LOOPBACK);
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (!i.address) continue;
      // IPv6 addresses are compared bracket-stripped (see hostnameOf).
      set.add(i.address.toLowerCase());
    }
  }
  for (const extra of String(process.env.HQ_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)) {
    set.add(extra);
  }
  cached = set;
  cachedAt = now;
  return set;
}

/** Force a rebuild on the next read (tests set env then re-check). */
export function _resetAllowlistForTest() {
  cached = null;
  cachedAt = 0;
}

/**
 * The bare hostname from a Host header ("host:port") or an Origin/URL
 * ("https://host:port"). Returns '' when there's nothing usable. IPv6 brackets
 * are stripped so the value matches os.networkInterfaces() output.
 */
export function hostnameOf(value) {
  if (!value) return '';
  const v = String(value).trim();
  if (!v) return '';
  // A full URL (Origin) — let URL do the parsing, including IPv6 brackets.
  if (v.includes('://')) {
    try {
      return stripBrackets(new URL(v).hostname.toLowerCase());
    } catch {
      return '\0'; // unparseable Origin: a sentinel that never matches → blocked
    }
  }
  // A Host header. Bracketed IPv6 first: "[::1]:8787" → "::1".
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    if (end === -1) return '\0';
    return stripBrackets(v.slice(0, end + 1).toLowerCase());
  }
  // "host:port" or bare "host". A bare IPv6 (multiple colons) has no port.
  const colons = (v.match(/:/g) || []).length;
  const host = colons === 1 ? v.slice(0, v.indexOf(':')) : v;
  return host.toLowerCase();
}

const stripBrackets = (h) => (h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h);

const isOurs = (hostname, allow) => Boolean(hostname) && allow.has(hostname);

/** The port an address names, '' for its scheme's own. */
const portOf = (url) => (URL.canParse(url) ? new URL(url).port : '\0');

/**
 * Decide one request. `method` matters only for the error text — the rule is
 * the same for every method, because rebinding turns a GET into an attack too.
 * Returns { ok: true } or { ok: false, code, reason }.
 */
export function guardRequest({ host, origin, method = 'GET' }, allow = currentAllowlist()) {
  if (!isOurs(hostnameOf(host), allow)) {
    return { ok: false, code: 403, reason: 'Host not recognized (possible DNS-rebinding attempt).' };
  }
  // Origin is optional (same-origin GETs and non-browser clients omit it), but
  // when present it must be ours — that is the cross-site block.
  if (origin != null && origin !== '' && !isOurs(hostnameOf(origin), allow)) {
    return { ok: false, code: 403, reason: `Cross-origin ${method} refused (origin not recognized).` };
  }
  // Same host, other port: a page served by some other local web server (a dev
  // server, another app) is a different origin and gets no say over HQ. A Host
  // header has no scheme, so the Origin's says what a missing port means: an https
  // address in front of HQ (Tailscale's) names none in either.
  if (origin != null && origin !== '' && portOf(origin) !== portOf(`${String(origin).split('://')[0]}://${host}`)) {
    return { ok: false, code: 403, reason: `Cross-origin ${method} refused (origin port).` };
  }
  return { ok: true };
}

/**
 * Third arm, for /api/ only: did one of HQ's own pages ask, or some other page?
 *
 * The rule above cannot tell. A link, a picture or a frame on another web page
 * sends a plain GET with no Origin, so it used to reach every GET route. The
 * browser names the asker in Sec-Fetch-Site, which no page can leave out: HQ's own
 * pages send `same-origin`, a typed address or a bookmark `none`. But `none` also
 * marks what the browser fetches by itself on another page's account (the address
 * inside a certificate, a page loaded ahead of time), so it only counts when the
 * user is going there: Sec-Fetch-Mode `navigate`, and no Sec-Purpose.
 * Programs that are not browsers send nothing and pass, as before. Browsers
 * also leave it out over plain http to a LAN address, so with HQ_HOST opened to
 * the network this arm covers this PC only.
 *
 * Not for pages: opening HQ itself from a link somewhere else is harmless.
 */
export function guardApi(req) {
  const site = req.headers['sec-fetch-site'];
  if (site === undefined || site === 'same-origin') return { ok: true };
  if (site === 'none' && req.headers['sec-fetch-mode'] === 'navigate' && !req.headers['sec-purpose']) return { ok: true };
  return { ok: false, code: 403, reason: 'Another web page asked for this; only HQ may.' };
}

/** HTTP entry point: reads headers off a node req. */
export function guardHttp(req, allow = currentAllowlist()) {
  return guardRequest(
    { host: req.headers.host, origin: req.headers.origin, method: req.method },
    allow
  );
}

/** WS-upgrade entry point: same rule (Origin is the load-bearing arm here). */
export function guardUpgrade(req, allow = currentAllowlist()) {
  return guardRequest(
    { host: req.headers.host, origin: req.headers.origin, method: 'UPGRADE' },
    allow
  );
}
