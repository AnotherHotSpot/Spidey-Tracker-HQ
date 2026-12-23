// OSIRIS RECON — the scan backend.
//
// WHY THIS FILE EXISTS
//
// Upstream's /api/scanner is a thin proxy: it validates the target, then
// forwards to a service at $SCANNER_URL that implements /scan/quick, /scan/ssl
// and friends. That service is NOT in the osiris repo — it is a private backend
// the public app talks to — so on a fresh clone all six of those RECON tools
// return "Scanner not configured". This module is that missing backend,
// reimplemented locally.
//
// Everything here is pure Node: node:net for TCP, node:tls for certificates,
// node:dns for name lookups, and fetch for the HTTP-shaped probes. Nothing
// shells out. That is a deliberate constraint, not an accident — it means no
// nmap, no Docker, and no WSL on this machine.
//
// SAFETY (do not weaken any of this without a reason you can write down)
//
//   • Every entry point runs validateHost() from lib/osiris/ssrf-guard.ts BEFORE
//     a socket is opened. That guard canonicalises the input and resolves names
//     first, so 127.0.0.1, 2130706433, ::1, 169.254.169.254, *.internal, and a
//     public name that resolves to a private address are all refused. HQ binds
//     loopback, so without this the scanner would be a tidy way to map the
//     user's own LAN. Known limit: a name whose owner changes the DNS answer
//     between this check and the connection a moment later is not caught.
//   • The scan-type allowlist is closed. Upstream deliberately withheld `deep`
//     (65k ports), `banner`, `ports` (arbitrary ranges) and `traceroute`; they
//     stay withheld here.
//   • Concurrency, per-socket timeouts and a whole-scan deadline are all bounded
//     so a scan cannot wedge the event loop or hold hundreds of sockets open.
//     HQ is one Node process; a runaway scan takes the whole app with it.
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns/promises';
import { safeFetch, validateHost } from './ssrf-guard.js';

// ── Bounds ──────────────────────────────────────────────────────────────────

const CONNECT_TIMEOUT_MS = 1500;   // per TCP probe
const MAX_CONCURRENT = 24;         // simultaneous sockets
const SCAN_DEADLINE_MS = 60_000;   // hard ceiling for any single scan
const HTTP_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 256 * 1024; // tech fingerprinting only needs the head

/**
 * The "quick" port set — the services worth knowing about on an internet-facing
 * host. Kept deliberately small: this is reconnaissance, not a sweep, and a
 * short curated list is both faster and far less likely to look like an attack
 * to the target.
 */
const QUICK_PORTS = [
  21, 22, 23, 25, 53, 80, 110, 111, 135, 139, 143, 161, 389, 443, 445, 465,
  587, 636, 993, 995, 1433, 1521, 2049, 2375, 2376, 3000, 3306, 3389, 5432,
  5672, 5900, 5985, 6379, 8000, 8080, 8443, 8888, 9000, 9200, 11211, 27017,
];

const SERVICE_NAMES = {
  21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'dns', 80: 'http',
  110: 'pop3', 111: 'rpcbind', 135: 'msrpc', 139: 'netbios-ssn', 143: 'imap',
  161: 'snmp', 389: 'ldap', 443: 'https', 445: 'microsoft-ds', 465: 'smtps',
  587: 'submission', 636: 'ldaps', 993: 'imaps', 995: 'pop3s', 1433: 'mssql',
  1521: 'oracle', 2049: 'nfs', 2375: 'docker', 2376: 'docker-tls', 3000: 'http-alt',
  3306: 'mysql', 3389: 'rdp', 5432: 'postgresql', 5672: 'amqp', 5900: 'vnc',
  5985: 'winrm', 6379: 'redis', 8000: 'http-alt', 8080: 'http-proxy',
  8443: 'https-alt', 8888: 'http-alt', 9000: 'http-alt', 9200: 'elasticsearch',
  11211: 'memcached', 27017: 'mongodb',
};

/**
 * Scan types this module will run. Mirrors upstream's ALLOWED_SCANS exactly —
 * including what is absent. See the safety note at the top of the file.
 */
export const SCAN_TYPES = new Set([
  'quick', 'ssl', 'headers', 'rdns', 'subdomains', 'tech', 'whois', 'geoloc', 'vuln',
]);

/** Types upstream withheld from public access, listed so the intent survives. */
export const WITHHELD_TYPES = new Set(['deep', 'ports', 'banner', 'traceroute']);

class ScanError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ── TCP ─────────────────────────────────────────────────────────────────────

/**
 * Open a TCP connection and resolve {open, banner}. Never rejects: a closed
 * port, a refused connection and a timeout are all ordinary results here.
 */
function probePort(host, port, timeout = CONNECT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let banner = '';
    let settled = false;

    const done = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ port, open, banner: banner.trim().slice(0, 200) || null });
    };

    socket.setTimeout(timeout);
    socket.once('connect', () => {
      // Give a chatty service (SSH, SMTP, FTP) a moment to greet us. We never
      // send anything — reading a volunteered banner is passive; probing for one
      // is what upstream withheld as the `banner` scan type.
      socket.setTimeout(400);
    });
    socket.once('data', (chunk) => { banner += chunk.toString('utf8', 0, 200); done(true); });
    socket.once('timeout', () => done(socket.readyState === 'open' || banner.length > 0 ? true : socket.connecting ? false : true));
    socket.once('error', () => done(false));
    socket.once('close', (hadError) => done(!hadError && banner.length > 0));

    socket.connect(port, host);
  });
}

/** Run `tasks` with a fixed worker pool. Bounded sockets, bounded memory. */
async function pooled(items, worker, limit = MAX_CONCURRENT) {
  const out = [];
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return out;
}

// ── Scanners ────────────────────────────────────────────────────────────────

async function scanQuick(host) {
  const started = Date.now();
  const results = await pooled(QUICK_PORTS, (p) => probePort(host, p));
  const ports = results
    .filter((r) => r.open)
    .map((r) => ({
      port: r.port,
      state: 'open',
      service: SERVICE_NAMES[r.port] || 'unknown',
      version: r.banner || undefined,
    }));
  return {
    host,
    scan_type: 'quick',
    ports,
    ports_scanned: QUICK_PORTS.length,
    duration: `${((Date.now() - started) / 1000).toFixed(1)}s`,
  };
}

async function scanSsl(host, port = 443) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      { host, port, servername: host, rejectUnauthorized: false, timeout: CONNECT_TIMEOUT_MS * 3 },
      () => {
        const cert = socket.getPeerCertificate(true);
        const cipher = socket.getCipher();
        const now = Date.now();
        const validTo = cert.valid_to ? new Date(cert.valid_to).getTime() : null;
        resolve({
          host,
          scan_type: 'ssl',
          authorized: socket.authorized,
          authorization_error: socket.authorizationError ? String(socket.authorizationError) : null,
          protocol: socket.getProtocol(),
          cipher: cipher ? { name: cipher.name, version: cipher.version, bits: cipher.standardName } : null,
          subject: cert.subject || null,
          issuer: cert.issuer || null,
          valid_from: cert.valid_from || null,
          valid_to: cert.valid_to || null,
          days_remaining: validTo ? Math.floor((validTo - now) / 86_400_000) : null,
          expired: validTo ? validTo < now : null,
          serial_number: cert.serialNumber || null,
          fingerprint_sha256: cert.fingerprint256 || null,
          san: cert.subjectaltname
            ? cert.subjectaltname.split(',').map((s) => s.trim().replace(/^DNS:/, ''))
            : [],
        });
        socket.end();
      },
    );
    socket.once('timeout', () => { socket.destroy(); reject(new ScanError('TLS handshake timed out', 504)); });
    socket.once('error', (e) => reject(new ScanError(`TLS handshake failed: ${e.message}`, 502)));
  });
}

/**
 * Security-header grading. The letter is a blunt instrument by design — it
 * reflects presence, not policy quality (a `default-src *` CSP still counts as
 * a CSP here), so `findings` carries the detail that the grade flattens.
 */
const SECURITY_HEADERS = [
  ['strict-transport-security', 'HSTS', 2],
  ['content-security-policy', 'CSP', 2],
  ['x-content-type-options', 'nosniff', 1],
  ['x-frame-options', 'clickjacking protection', 1],
  ['referrer-policy', 'referrer policy', 1],
  ['permissions-policy', 'permissions policy', 1],
];

async function scanHeaders(host) {
  const url = /^https?:\/\//i.test(host) ? host : `https://${host}`;
  // safeFetch: the target may answer with a redirect to this PC or the home network.
  const res = await safeFetch(url, {
    method: 'GET',
    maxRedirects: 10,
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { 'User-Agent': 'OSIRIS-Recon/1.0' },
  }).catch((e) => { throw new ScanError(`HTTP request failed: ${e.message}`, 502); });

  const headers = Object.fromEntries(res.headers.entries());
  const present = [];
  const missing = [];
  let score = 0;
  const max = SECURITY_HEADERS.reduce((s, [, , w]) => s + w, 0);

  for (const [name, label, weight] of SECURITY_HEADERS) {
    if (headers[name]) { present.push({ header: name, label, value: headers[name] }); score += weight; }
    else missing.push({ header: name, label });
  }

  const pct = (score / max) * 100;
  const grade = pct >= 90 ? 'A' : pct >= 75 ? 'B' : pct >= 55 ? 'C' : pct >= 35 ? 'D' : 'F';

  return {
    host,
    scan_type: 'headers',
    url: res.url,
    status: res.status,
    grade,
    score: `${score}/${max}`,
    server: headers.server || null,
    powered_by: headers['x-powered-by'] || null,
    present,
    missing,
    findings: missing.map((m) => `Missing ${m.label} (${m.header})`),
    headers,
  };
}

async function scanRdns(host) {
  const { resolved } = await validateHost(host);
  const ip = resolved?.[0] || host;
  const names = await dns.reverse(ip).catch(() => []);
  return { host, scan_type: 'rdns', ip, hostnames: names };
}

/**
 * Subdomain enumeration via certificate transparency (crt.sh), then a DNS
 * resolution pass so the caller sees which of them are actually live.
 *
 * CT rather than a wordlist on purpose: it is passive — every name comes from a
 * publicly logged certificate, so the target is never touched during discovery.
 */
async function scanSubdomains(host) {
  const res = await fetch(`https://crt.sh/?q=${encodeURIComponent(`%.${host}`)}&output=json`, {
    signal: AbortSignal.timeout(25_000),
    headers: { 'User-Agent': 'OSIRIS-Recon/1.0', Accept: 'application/json' },
  }).catch((e) => { throw new ScanError(`crt.sh unavailable: ${e.message}`, 502); });

  if (!res.ok) throw new ScanError(`crt.sh returned ${res.status}`, 502);
  const rows = await res.json().catch(() => []);

  const names = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    for (const n of String(row.name_value || '').split('\n')) {
      const clean = n.trim().toLowerCase().replace(/^\*\./, '');
      if (clean.endsWith(host.toLowerCase()) && clean !== host.toLowerCase()) names.add(clean);
    }
  }

  const candidates = [...names].sort().slice(0, 200);
  const checked = await pooled(candidates, async (name) => {
    const addrs = await dns.resolve4(name).catch(() => []);
    return { name, resolves: addrs.length > 0, addresses: addrs.slice(0, 3) };
  }, 16);

  return {
    host,
    scan_type: 'subdomains',
    source: 'certificate transparency (crt.sh)',
    total_found: names.size,
    checked: candidates.length,
    live: checked.filter((c) => c.resolves).length,
    subdomains: checked,
  };
}

const TECH_SIGNATURES = [
  [/x-powered-by:\s*express/i, 'Express'],
  [/x-powered-by:\s*php\/?([\d.]+)?/i, 'PHP'],
  [/x-powered-by:\s*asp\.net/i, 'ASP.NET'],
  [/server:\s*nginx\/?([\d.]+)?/i, 'nginx'],
  [/server:\s*apache\/?([\d.]+)?/i, 'Apache'],
  [/server:\s*cloudflare/i, 'Cloudflare'],
  [/server:\s*microsoft-iis\/?([\d.]+)?/i, 'IIS'],
  [/x-vercel-id/i, 'Vercel'],
  [/x-amz-cf-id/i, 'AWS CloudFront'],
  [/x-shopify-stage/i, 'Shopify'],
  [/x-drupal-cache/i, 'Drupal'],
  [/<meta[^>]+generator[^>]+wordpress/i, 'WordPress'],
  [/\/_next\/static\//i, 'Next.js'],
  [/<div[^>]+id=["']__nuxt/i, 'Nuxt'],
  [/ng-version=/i, 'Angular'],
  [/<div[^>]+id=["']root["']/i, 'React (probable)'],
  [/wp-content\//i, 'WordPress'],
  [/cdn\.shopify\.com/i, 'Shopify'],
  [/gtag\(|googletagmanager\.com/i, 'Google Tag Manager'],
];

async function scanTech(host) {
  const url = /^https?:\/\//i.test(host) ? host : `https://${host}`;
  const res = await safeFetch(url, {
    maxRedirects: 10,
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: { 'User-Agent': 'OSIRIS-Recon/1.0' },
  }).catch((e) => { throw new ScanError(`HTTP request failed: ${e.message}`, 502); });

  const headerText = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');

  // Read a bounded prefix — fingerprints live in the head, and a hostile or
  // merely enormous response should not be able to balloon this process.
  let body = '';
  const reader = res.body?.getReader();
  if (reader) {
    let total = 0;
    const decoder = new TextDecoder();
    while (total < MAX_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      body += decoder.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});
  }

  const haystack = `${headerText}\n${body}`;
  const technologies = [...new Set(
    TECH_SIGNATURES.filter(([re]) => re.test(haystack)).map(([, name]) => name),
  )];

  const titleMatch = body.match(/<title[^>]*>([^<]{0,200})<\/title>/i);

  return {
    host,
    scan_type: 'tech',
    url: res.url,
    status: res.status,
    title: titleMatch ? titleMatch[1].trim() : null,
    server: res.headers.get('server') || null,
    powered_by: res.headers.get('x-powered-by') || null,
    technologies,
    bytes_analyzed: body.length,
  };
}

/** WHOIS over TCP :43, following one registry referral. */
async function whoisQuery(server, query, timeout = 8000) {
  // Every server after the first is named by the one before it.
  const { ok, reason } = await validateHost(server);
  if (!ok) throw new ScanError(`WHOIS server refused: ${reason}`, 502);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(43, server);
    let data = '';
    socket.setTimeout(timeout);
    socket.once('connect', () => socket.write(`${query}\r\n`));
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.length > 128 * 1024) socket.destroy(); // runaway registry response
    });
    socket.once('end', () => resolve(data));
    socket.once('close', () => resolve(data));
    socket.once('timeout', () => { socket.destroy(); data ? resolve(data) : reject(new ScanError('WHOIS timed out', 504)); });
    socket.once('error', (e) => reject(new ScanError(`WHOIS failed: ${e.message}`, 502)));
  });
}

const REFER_RE = /^\s*(?:refer|whois):\s*(\S+)/im;

async function scanWhois(host) {
  // The referral chain starts at the TLD, not the domain. Asking IANA about
  // "example.com" returns IANA's own record for it and no `refer:` line; asking
  // about "com" is what yields `refer: whois.verisign-grs.com`. Getting this
  // backwards silently returns a near-empty record for every domain.
  const tld = host.split('.').pop();
  const ianaTld = await whoisQuery('whois.iana.org', tld).catch(() => '');
  const registryServer = ianaTld.match(REFER_RE)?.[1];

  let raw = '';
  let server = 'whois.iana.org';

  if (registryServer) {
    raw = await whoisQuery(registryServer, host).catch(() => '');
    if (raw.trim()) server = registryServer;
  }

  // Thin registries (.com/.net) answer with the sponsoring registrar's own
  // WHOIS server and little else; that second hop is where the contact and
  // status detail lives.
  const registrarServer = raw.match(/^\s*Registrar WHOIS Server:\s*(\S+)/im)?.[1];
  if (registrarServer && registrarServer.toLowerCase() !== server.toLowerCase()) {
    const deeper = await whoisQuery(registrarServer, host).catch(() => '');
    // Only take the deeper answer if it is actually richer — some registrars
    // return a stub or a rate-limit notice.
    if (deeper.trim().length > raw.trim().length / 2 && /Registrar|Name Server|Creation/i.test(deeper)) {
      raw = `${raw}\n\n%%% via ${registrarServer} %%%\n\n${deeper}`;
      server = `${server} -> ${registrarServer}`;
    }
  }

  if (!raw.trim()) {
    // Last resort: some ccTLDs have no IANA referral but do answer directly.
    raw = await whoisQuery('whois.iana.org', host).catch(() => '');
  }
  if (!raw.trim()) throw new ScanError('No WHOIS data returned for this target', 502);

  const field = (...names) => {
    for (const n of names) {
      const m = raw.match(new RegExp(`^\\s*${n}\\s*:\\s*(.+)$`, 'im'));
      if (m) return m[1].trim();
    }
    return null;
  };

  return {
    host,
    scan_type: 'whois',
    whois_server: server,
    registrar: field('Registrar', 'registrar'),
    created: field('Creation Date', 'created', 'Registered on'),
    updated: field('Updated Date', 'last-modified', 'Last updated'),
    expires: field('Registry Expiry Date', 'Expiry Date', 'paid-till', 'Expiry date'),
    registrant_org: field('Registrant Organization', 'org', 'OrgName'),
    registrant_country: field('Registrant Country', 'country'),
    name_servers: [...raw.matchAll(/^\s*(?:Name Server|nserver)\s*:\s*(\S+)/gim)]
      .map((m) => m[1].toLowerCase())
      .filter((v, i, a) => a.indexOf(v) === i),
    status: [...raw.matchAll(/^\s*(?:Domain Status|status)\s*:\s*(.+)$/gim)]
      .map((m) => m[1].trim())
      .slice(0, 8),
    raw: raw.slice(0, 8000),
  };
}

async function scanGeoloc(host) {
  const { resolved } = await validateHost(host);
  const ip = resolved?.[0] || host;
  const res = await fetch(
    `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,country,countryCode,region,regionName,city,zip,lat,lon,timezone,isp,org,as,reverse`,
    { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) },
  ).catch((e) => { throw new ScanError(`Geolocation lookup failed: ${e.message}`, 502); });

  const data = await res.json();
  if (data.status !== 'success') throw new ScanError(data.message || 'Geolocation failed', 502);

  return {
    host, scan_type: 'geoloc', ip,
    country: data.country, country_code: data.countryCode,
    region: data.regionName, city: data.city, zip: data.zip,
    lat: data.lat, lon: data.lon, timezone: data.timezone,
    isp: data.isp, org: data.org, asn: data.as, reverse: data.reverse,
  };
}

/**
 * VULN SWEEP — and read this before trusting the output.
 *
 * This is CVE CORRELATION, not vulnerability scanning. It port-scans, reads the
 * banners services volunteer, extracts product/version strings, and asks a
 * public CVE database what is known against them. It never sends a payload,
 * never confirms exploitability, and cannot see anything a banner does not say.
 *
 * So: false positives are expected (a backported patch keeps the old version
 * string), and a clean result proves nothing. The response carries `method` and
 * `caveat` so the UI can say this rather than implying an nmap NSE-grade sweep.
 */
/**
 * Pull a product/version pair out of a service banner.
 *
 * The naive "first thing that looks like name+version" match is wrong on the
 * most common banner there is. An SSH greeting reads
 *
 *     SSH-2.0-OpenSSH_6.6.1p1 Ubuntu-2ubuntu2.13
 *
 * where `SSH-2.0` is the PROTOCOL version and `OpenSSH_6.6.1` is the software.
 * Matching left-to-right yields "ssh 2.0" and correlates to SSH protocol CVEs
 * from 1999 that have nothing to do with the host. So the transport prefix is
 * stripped first, and bare protocol tokens are refused outright.
 */
const PROTOCOL_TOKENS = new Set(['ssh', 'http', 'https', 'smtp', 'ftp', 'imap', 'pop3', 'tls', 'ssl', 'sip']);

function parseProduct(banner) {
  if (!banner) return null;

  // "SSH-2.0-OpenSSH_6.6.1p1 ..." -> "OpenSSH_6.6.1p1 ..."
  let text = banner.replace(/^SSH-\d+\.\d+-/i, '');

  // Take every plausible name+version pair, then pick the first that is not a
  // bare protocol name.
  const candidates = [...text.matchAll(/([A-Za-z][A-Za-z0-9_+-]{2,})[\/ _-]v?(\d+\.\d+(?:\.\d+)?)/g)];
  for (const m of candidates) {
    const product = m[1].toLowerCase().replace(/[_-]+$/, '');
    if (PROTOCOL_TOKENS.has(product)) continue;
    return { product, version: m[2] };
  }
  return null;
}

const NVD_API = 'https://services.nvd.nist.gov/rest/json/cves/2.0';

/**
 * Ask NVD what is known against a product/version pair.
 *
 * Two things worth knowing about the query:
 *
 *  • NVD's keywordSearch matches the CVE DESCRIPTION TEXT, not a version range.
 *    "OpenSSH 6.6.1" returns nothing because no description contains that exact
 *    string; "openssh 6.6" returns the relevant records. So the patch component
 *    is dropped and matching is major.minor. This is approximate by nature —
 *    which is what the `caveat` on the response says.
 *  • Keyless NVD allows ~5 requests per 30s and answers 403 above that. Callers
 *    must keep concurrency at 1 and space requests out; scanVuln does.
 */
async function lookupCves(product, version) {
  const majorMinor = version.split('.').slice(0, 2).join('.');
  const url = `${NVD_API}?keywordSearch=${encodeURIComponent(`${product} ${majorMinor}`)}&resultsPerPage=15`;

  const res = await fetch(url, {
    signal: AbortSignal.timeout(25_000),
    headers: { 'User-Agent': 'OSIRIS-Recon/1.0', Accept: 'application/json' },
  }).catch(() => null);
  if (!res || !res.ok) return [];

  const data = await res.json().catch(() => null);
  const items = Array.isArray(data?.vulnerabilities) ? data.vulnerabilities : [];

  return items.map(({ cve }) => {
    if (!cve?.id) return null;
    const m = cve.metrics || {};
    const cvss =
      m.cvssMetricV31?.[0]?.cvssData?.baseScore ??
      m.cvssMetricV30?.[0]?.cvssData?.baseScore ??
      m.cvssMetricV2?.[0]?.cvssData?.baseScore ??
      null;
    return {
      id: cve.id,
      cvss,
      severity: cvss >= 9 ? 'CRITICAL' : cvss >= 7 ? 'HIGH' : cvss >= 4 ? 'MEDIUM' : 'LOW',
      description: String(
        cve.descriptions?.find((d) => d.lang === 'en')?.value || '',
      ).slice(0, 400),
      published: cve.published || null,
      type: 'cve',
      is_exploit: false,
      matched_on: `${product} ${majorMinor}`,
    };
  }).filter(Boolean);
}

async function scanVuln(host) {
  const portScan = await scanQuick(host);
  const fingerprints = portScan.ports
    .map((p) => ({ port: p.port, service: p.service, ...(parseProduct(p.version) || {}) }))
    .filter((f) => f.product);

  // Strictly serial with a gap between calls: keyless NVD allows roughly 5
  // requests per 30 seconds and returns 403 past that, so a parallel pool here
  // would mostly produce rate-limit errors. Capped at 5 fingerprints, which
  // keeps the whole scan inside SCAN_DEADLINE_MS.
  const vulnerabilities = [];
  for (const [i, f] of fingerprints.slice(0, 5).entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 6500));
    vulnerabilities.push(...await lookupCves(f.product, f.version));
  }

  const worst = vulnerabilities.reduce((m, v) => Math.max(m, v.cvss || 0), 0);

  return {
    target: host,
    scan_type: 'vuln',
    method: 'banner fingerprint -> CVE database correlation',
    caveat:
      'Correlation only: versions are read from service banners, no payloads are sent and ' +
      'no finding is verified against the host. Backported patches produce false positives, ' +
      'and an empty result does not mean the host is not vulnerable.',
    open_ports: portScan.ports.length,
    fingerprinted: fingerprints,
    risk_level: worst >= 9 ? 'CRITICAL' : worst >= 7 ? 'HIGH' : worst >= 4 ? 'MEDIUM' : vulnerabilities.length ? 'LOW' : 'NONE OBSERVED',
    vulnerabilities,
  };
}

const SCANNERS = {
  quick: scanQuick,
  ssl: scanSsl,
  headers: scanHeaders,
  rdns: scanRdns,
  subdomains: scanSubdomains,
  tech: scanTech,
  whois: scanWhois,
  geoloc: scanGeoloc,
  vuln: scanVuln,
};

// ── Entry point ─────────────────────────────────────────────────────────────

/**
 * Run one scan. Throws ScanError (carrying `.status`) for anything the caller
 * should surface as a specific HTTP status.
 *
 * The SSRF check happens HERE rather than in the route so it cannot be skipped
 * by a future second caller.
 */
export async function runScan(type, target) {
  const kind = String(type || '').toLowerCase().trim();

  if (WITHHELD_TYPES.has(kind)) {
    throw new ScanError(`Scan type '${kind}' is intentionally not available`, 403);
  }
  if (!SCAN_TYPES.has(kind)) {
    throw new ScanError(`Invalid scan type. Allowed: ${[...SCAN_TYPES].join(', ')}`, 400);
  }

  // Accept a URL for the HTTP-shaped scans, but validate the HOSTNAME.
  const raw = String(target || '').trim();
  if (!raw) throw new ScanError('Target is required', 400);
  let host = raw;
  if (/^https?:\/\//i.test(raw)) {
    try { host = new URL(raw).hostname; }
    catch { throw new ScanError('Malformed target URL', 400); }
  }
  host = host.replace(/^\[|\]$/g, '').split('/')[0];

  const verdict = await validateHost(host);
  if (!verdict.ok) {
    throw new ScanError(`Target refused: ${verdict.reason}`, 403);
  }

  const scanner = SCANNERS[kind];
  const started = Date.now();

  // Whole-scan deadline. Individual probes have their own timeouts; this is the
  // backstop for a scan that is slow in aggregate rather than at any one step.
  const result = await Promise.race([
    scanner(host),
    new Promise((_, reject) =>
      setTimeout(() => reject(new ScanError('Scan exceeded time limit', 504)), SCAN_DEADLINE_MS),
    ),
  ]);

  return {
    ...result,
    target: result.target || host,
    resolved: verdict.resolved,
    scan_time: `${((Date.now() - started) / 1000).toFixed(1)}s`,
    generated_at: new Date().toISOString(),
  };
}

export { ScanError, whoisQuery };
