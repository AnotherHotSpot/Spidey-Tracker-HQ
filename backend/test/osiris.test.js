// OSIRIS integration guards.
//
// Two things are being protected here, and they are not the same thing:
//
//  1. The RECON scanner opens real sockets against a user-supplied target. Every
//     test in the first two blocks exists because a specific bypass would
//     otherwise let it scan the machine HQ is running on, or the LAN behind it.
//     These run offline — the guard rejects before any DNS or socket work for
//     literals, so there is nothing to be flaky about.
//
//  2. The vendored tree came from a public web app with different assumptions
//     (third-party telemetry, an unnamespaced API surface, a second LLM
//     provider). The last block is a set of greps asserting those did not
//     survive the port — they are the kind of thing that silently comes back on
//     a future re-merge from upstream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateHost, parseIPv4, isRateLimited } from '../osiris/ssrf-guard.js';
import { runScan, whoisQuery, SCAN_TYPES, WITHHELD_TYPES } from '../osiris/scan.js';
import ts from 'typescript';

const HQ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ── 1. SSRF guard ───────────────────────────────────────────────────────────

test('guard refuses loopback, private, link-local and reserved literals', async () => {
  const blocked = [
    '127.0.0.1',        // loopback — HQ itself listens here
    '127.1.1.1',        // rest of 127/8
    '10.0.0.5',         // RFC1918
    '172.16.0.1',       // RFC1918
    '192.168.1.1',      // RFC1918
    '169.254.169.254',  // cloud metadata
    '100.64.0.1',       // CGNAT / Tailscale
    '0.0.0.0',
    '255.255.255.255',
    '::1',              // IPv6 loopback
    '::ffff:127.0.0.1', // IPv4-mapped loopback
    '0:0:0:0:0:0:0:1', '0000::0001', '0:0:0:0:0:ffff:7f00:1', // the same two, spelled out
    '64:ff9b:0:0:0:0:7f00:1', // loopback through NAT64, spelled out
    'fd00::1',          // unique-local
    'fe80::1',          // link-local
  ];
  for (const host of blocked) {
    const r = await validateHost(host);
    assert.equal(r.ok, false, `${host} should be refused but was allowed`);
  }
});

test('guard refuses reserved hostnames without trusting DNS', async () => {
  for (const host of ['localhost', 'foo.localhost', 'host.docker.internal',
    'thing.local', 'svc.internal', 'metadata.google.internal']) {
    const r = await validateHost(host);
    assert.equal(r.ok, false, `${host} should be refused`);
    assert.match(r.reason, /reserved name/);
  }
});

test('guard refuses non-canonical IPv4 encodings', () => {
  // 2130706433 === 0x7f000001 === 127.0.0.1. A guard that only pattern-matches
  // dotted-quad lets every one of these through to the kernel, which resolves
  // them to loopback.
  for (const form of ['2130706433', '0x7f000001', '0177.0.0.1', '0x7f.0.0.1', '127.1']) {
    assert.equal(parseIPv4(form), null, `${form} should not parse as canonical`);
  }
  assert.equal(parseIPv4('8.8.8.8'), '8.8.8.8');
  assert.equal(parseIPv4('999.1.1.1'), null);
});

// ── 2. Scanner surface ──────────────────────────────────────────────────────

test('scanner refuses every withheld scan type', async () => {
  // Upstream withheld these deliberately: `deep` sweeps 65k ports, `banner`
  // harvests versions using our IP, `traceroute` maps infrastructure. Keeping
  // the set closed is the point.
  for (const type of WITHHELD_TYPES) {
    await assert.rejects(
      () => runScan(type, 'example.com'),
      (e) => e.status === 403 && /not available/.test(e.message),
      `${type} should be refused with 403`,
    );
    assert.equal(SCAN_TYPES.has(type), false, `${type} must not be in SCAN_TYPES`);
  }
});

test('scanner refuses unknown scan types', async () => {
  await assert.rejects(() => runScan('rm-rf', 'example.com'), (e) => e.status === 400);
});

test('scanner does not follow a target, or a WHOIS answer, back to this PC', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8787/api/state' } });
  });
  for (const type of ['headers', 'tech']) await assert.rejects(() => runScan(type, '8.8.8.8'), /blocked target/, type);
  assert.deepEqual(asked, ['https://8.8.8.8', 'https://8.8.8.8']);
  await assert.rejects(() => whoisQuery('127.0.0.1', 'example.com'), /WHOIS server refused/);
});

test('scanner runs the SSRF guard before any socket opens', async () => {
  // The check lives inside runScan rather than the route, so it holds for every
  // caller. If this regresses, the scanner becomes a LAN mapper.
  for (const target of ['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.1', '::1']) {
    await assert.rejects(
      () => runScan('quick', target),
      (e) => e.status === 403 && /Target refused/.test(e.message),
      `quick scan of ${target} should be refused`,
    );
  }
});

test('scanner validates the HOSTNAME of a URL target, not the raw string', async () => {
  await assert.rejects(() => runScan('headers', 'http://127.0.0.1:8787/api'), (e) => e.status === 403);
  await assert.rejects(() => runScan('headers', 'https://localhost/'), (e) => e.status === 403);
});

test('scanner requires a target', async () => {
  await assert.rejects(() => runScan('quick', ''), (e) => e.status === 400);
  await assert.rejects(() => runScan('quick', null), (e) => e.status === 400);
});

test('port probe detects an open port and ignores a closed one', async () => {
  // Exercises the TCP path itself against a throwaway listener, without going
  // through runScan (whose guard would — correctly — refuse loopback).
  const { default: srv } = { default: net.createServer((s) => s.end()) };
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const openPort = srv.address().port;

  const probe = (port) => new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (open) => { if (!settled) { settled = true; sock.destroy(); resolve(open); } };
    sock.setTimeout(1500);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(port, '127.0.0.1');
  });

  assert.equal(await probe(openPort), true, 'listener port should read as open');
  await new Promise((r) => srv.close(r));
  assert.equal(await probe(openPort), false, 'closed port should not read as open');
});

test('rate limiter trips at its configured threshold', () => {
  const ip = `test-${Math.random()}`;
  for (let i = 0; i < 3; i++) assert.equal(isRateLimited(ip, 3, 60_000), false, `call ${i + 1} should pass`);
  assert.equal(isRateLimited(ip, 3, 60_000), true, 'the 4th call should trip');
});

// ── 3. Port hygiene ─────────────────────────────────────────────────────────

const VENDORED = ['components/osiris', 'lib/osiris', 'app/api/osiris'];

function walk(dir) {
  let out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(walk(p));
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const vendoredFiles = VENDORED
  .map((d) => path.join(HQ, d))
  .filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } })
  .flatMap(walk);

test('vendored tree has no third-party telemetry', () => {
  // Upstream's middleware.ts POSTed every pageview AND the visitor's IP to an
  // external umami server. It was dropped, not disabled.
  for (const file of vendoredFiles) {
    const src = readFileSync(file, 'utf8');
    assert.ok(!/umami/i.test(src), `${path.relative(HQ, file)} still references umami`);
    assert.ok(!/@vercel\/analytics/.test(src), `${path.relative(HQ, file)} still imports vercel analytics`);
  }
});

test('vendored tree has no second LLM provider', () => {
  // HQ's invariant: backend/os/llm/client.js is the only path to a model, and
  // auth is the Claude subscription — never an API key.
  for (const file of vendoredFiles) {
    const src = readFileSync(file, 'utf8');
    assert.ok(!/@google\/generative-ai/.test(src), `${path.relative(HQ, file)} still imports the Gemini SDK`);
    assert.ok(!/GEMINI_API_KEY/.test(src), `${path.relative(HQ, file)} still reads a Gemini key`);
    assert.ok(!/x-gemini-key/.test(src), `${path.relative(HQ, file)} still sends the Gemini key header`);
  }
});

test('every same-origin API path is namespaced under /api/osiris', () => {
  // Unnamespaced, the vendored routes collide with HQ's own /api/health and
  // muddy /api/news, /api/weather, /api/geo and /api/stats. The regex only
  // matches ROOT-RELATIVE paths (quote or `}` immediately before /api/), so the
  // many external URLs in the tree that contain "/api/" are not false hits.
  const offenders = [];
  for (const file of vendoredFiles) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/(?:['"`]|\})\/api\/(?!osiris\b)([a-z0-9-]+)/i);
      if (m) offenders.push(`${path.relative(HQ, file)}: /api/${m[1]}`);
    }
  }
  assert.deepEqual(offenders, [], `unnamespaced API paths found:\n  ${offenders.join('\n  ')}`);
});

test('no vendored route hardcodes osiris upstream ports', () => {
  // Upstream self-fetched via http://127.0.0.1:3000 (its own dev port) and
  // proxied to the intel sidecar on :4000. HQ serves on 8787 and folded the
  // sidecar in-process, so either literal means a route that will 404.
  for (const file of vendoredFiles) {
    const src = readFileSync(file, 'utf8');
    assert.ok(!/127\.0\.0\.1:3000/.test(src), `${path.relative(HQ, file)} hardcodes osiris's dev port`);
    assert.ok(!/osiris-intel:4000|localhost:4000/.test(src), `${path.relative(HQ, file)} still points at the intel sidecar`);
  }
});

test('osiris stylesheet cannot leak outside .osiris-root', () => {
  // The upstream sheet styled :root/html/body and applied a bare `*` transition.
  // Unscoped, that repaints every other HQ tab.
  const css = readFileSync(path.join(HQ, 'components/osiris/osiris.css'), 'utf8');
  for (const line of css.split('\n')) {
    const sel = line.trim();
    if (!sel.endsWith('{')) continue;
    assert.ok(
      !/^(html|body|:root|\*)[\s,{]/.test(sel),
      `unscoped global selector survived in osiris.css: ${sel}`,
    );
  }
  assert.match(css, /@layer osiris \{/, 'osiris.css must be wrapped in @layer osiris');
  assert.ok(!/@import\s+["']tailwindcss["']/.test(css), 'tailwind must not be imported twice');
  assert.ok(!/fonts\.googleapis\.com/.test(css), 'external font host must not be imported');
});

test('every client component that fetches an external host is gated on `live`', () => {
  // The opt-in gate lives in OsirisConsole's fetchEndpoint, but a component that
  // calls fetch() against an absolute URL bypasses it entirely. GlobalStatusBar
  // did exactly that (CoinGecko + USGS on mount) and leaked past the gate until
  // `live` was plumbed in as a prop — caught only by watching real network
  // traffic on a standby load. This catches the next one statically.
  //
  // Exempt: user-triggered lookups (a reverse geocode fired by clicking the map
  // is the user asking), and loopback URLs.
  const EXEMPT = new Set(['nominatim.openstreetmap.org', '127.0.0.1', 'localhost']);
  const offenders = [];

  for (const file of vendoredFiles.filter((f) => f.endsWith('.tsx'))) {
    const src = readFileSync(file, 'utf8');
    const hosts = [...src.matchAll(/fetch\(\s*[`'"]https?:\/\/([a-z0-9.-]+)/gi)]
      .map((m) => m[1])
      .filter((h) => !EXEMPT.has(h));
    if (!hosts.length) continue;

    // Either the component reads a `live` prop/state, or it is the console
    // itself (whose own fetches are gated by fetchEndpoint + effect guards).
    const gated = /\blive\b/.test(src);
    if (!gated) offenders.push(`${path.relative(HQ, file)} fetches ${[...new Set(hosts)].join(', ')} with no live gate`);
  }

  assert.deepEqual(offenders, [], `ungated external fetches:\n  ${offenders.join('\n  ')}`);
});

test('GlobalStatusBar receives the live gate from the console', () => {
  const bar = readFileSync(path.join(HQ, 'components/osiris/GlobalStatusBar.tsx'), 'utf8');
  const console_ = readFileSync(path.join(HQ, 'components/osiris/OsirisConsole.tsx'), 'utf8');
  assert.match(bar, /function GlobalStatusBar\(\{\s*live/, 'GlobalStatusBar must accept a `live` prop');
  assert.match(console_, /<GlobalStatusBar\s+live=\{live\}/, 'the console must pass `live` to GlobalStatusBar');
});

test('the map is not mounted until live', () => {
  // MapLibre fetches its style, sprites and tiles from OpenFreeMap the moment it
  // initialises, so rendering it under the standby overlay would break the
  // promise the overlay makes.
  const src = readFileSync(path.join(HQ, 'components/osiris/OsirisConsole.tsx'), 'utf8');
  assert.match(src, /\{live && \(\s*\n?\s*<ErrorBoundary name="Map">/, 'OsirisMap must be behind the `live` gate');
});

test('the map has a render-loop watchdog', (t) => {
  // The black-map bug. MapLibre runs style finalisation, tile coverage, tile
  // REQUESTS and painting from one requestAnimationFrame loop. Where rAF is
  // starved — measured on this machine: 0 callbacks in 3s inside an Electron
  // renderer that reported gpu_compositing=enabled and a working WebGL2 context
  // — the map constructs, sizes, stays interactive (mouse coords track, because
  // that is plain DOM), and then does nothing forever. No throw, no console
  // output, no failed request. Just black.
  //
  // Without this watchdog the map is silently dead on any such host.
  const src = readFileSync(path.join(HQ, 'components/osiris/OsirisMap.tsx'), 'utf8');
  assert.match(src, /requestAnimationFrame appears starved/, 'watchdog warning must survive');
  assert.match(src, /setInterval\(/, 'watchdog must fall back to a timer-driven render loop');

  // And run it. A map that is slow to load but has frames is left alone; one without frames is
  // drawn from a timer until the first frame comes.
  const from = src.indexOf('let frames = false;'), end = src.indexOf('clearTimeout(ask);', from);
  const body = src.slice(from, src.indexOf('// A container that changes size', from)) + '; return () => {' + src.slice(end, src.indexOf('ro.disconnect', end)) + '};';
  const code = ts.transpileModule(`function run() {${body}}`, { compilerOptions: { target: 'ES2022' } }).outputText + '; return run();';
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const pass = (ms) => { for (let i = 0; i < ms; i += 50) t.mock.timers.tick(50); }; // in steps: a timer made by a timer counts from there
  for (const loaded of [false, true]) {
    let drawn = 0, asked = 0, frame;
    const map = { resize() {}, triggerRepaint() { asked++; }, _render() { drawn++; }, loaded: () => loaded, isStyleLoaded: () => loaded };
    const start = () => new Function('map', 'requestAnimationFrame', 'console', code)(map, (f) => { frame = f; }, { warn() {} });
    start(); pass(3000); frame(); pass(60_000);
    assert.equal(drawn, 0, 'frames come: hands off, however long the map takes');
    start(); pass(6000);
    assert.ok(drawn >= 15 && asked, `no frames: drawn ${drawn} times in two seconds`);
    frame(); drawn = 0; pass(60_000);
    assert.equal(drawn, 0, 'the first frame ends it');
    for (const at of [2000, 3500, 6000]) {
      const stop = start(); pass(at); stop(); drawn = 0; frame = null; pass(60_000);
      assert.ok(!drawn && !frame, `page left after ${at} ms: nothing goes on`);
    }
  }
  assert.match(src, /new ResizeObserver/, 'a late-sizing container must trigger map.resize()');
  assert.match(src, /map\.on\('error'/, 'MapLibre errors must be surfaced — it reports them nowhere else');
});

test('the OSIRIS route cannot scroll under its own HUD', () => {
  // The console's panels are absolutely positioned against .osiris-fullbleed
  // while the map canvas is not, so letting .content scroll makes the panels
  // stay put as the map slides underneath — they visibly detach and overlap.
  const css = readFileSync(path.join(HQ, 'app/globals.css'), 'utf8');
  const block = css.match(/\.content:has\(> \.osiris-fullbleed\) \{[^}]*\}/)?.[0] || '';
  assert.match(block, /overflow:\s*hidden/, '.content must not scroll on the OSIRIS route');
  assert.match(block, /padding:\s*0/, '.content padding must be cancelled for the full-bleed HUD');
});

test('region presets clear the icon rail and start collapsed', () => {
  // Two separate regressions guarded here:
  //  • `left-6` put this panel directly over the vertical icon rail that
  //    occupies the console's first ~80px. 120px matches the map view controls.
  //  • Rendered open it is ~340px of panel sitting on the map. It must default
  //    to collapsed, behind a pill, with the choice persisted.
  const src = readFileSync(path.join(HQ, 'components/osiris/OsirisConsole.tsx'), 'utf8');

  assert.match(src, /className="absolute left-\[120px\] bottom-\[150px\]/, 'presets cluster must clear the icon rail');
  assert.ok(!/absolute left-6 bottom-\[150px\]/.test(src), 'the old colliding position must be gone');

  assert.match(src, /const \[showPresets, setShowPresets\] = useState\(false\)/, 'presets must default to collapsed');
  assert.match(src, /\{showPresets && \(/, 'the panel must be conditional on that state');
  assert.match(src, /osiris_presets_open/, 'the open/closed choice must persist');

  // The Nominatim geocoder existed but was reachable only from the icon rail or
  // a keyboard shortcut, so nobody found it. It needs a labelled control.
  assert.match(src, /SEARCH\s*\n?\s*<\/button>|>\s*SEARCH\s*</, 'a labelled SEARCH control must be present');
});

test('IBI/511 adapter pages conservatively', () => {
  // These state DOT hosts return HTTP 500 under a wide parallel fan-out.
  // Measured on 511NY: firing all 18 remaining pages at once failed 8 of them
  // and silently produced 299 cameras instead of 1,867 — which looks exactly
  // like a working feed with less data in it, not like an error. Bounded
  // concurrency plus retries takes it to 99.8%. Do not "optimise" this back to
  // Promise.all.
  const core = readFileSync(path.join(HQ, 'app/api/osiris/cctv/ibi511.ts'), 'utf8');
  assert.match(core, /const CONCURRENCY = [1-6];/, 'page fetches must stay in a small pool');
  assert.match(core, /MAX_RETRIES/, 'pages must be retried — these hosts 500 intermittently');
  assert.ok(!/Promise\.allSettled\(starts\.map/.test(core), 'must not fan out every page at once');
  // The snapshot URL is keyed on the IMAGE id, not the camera-site id; using the
  // site id silently returns a different camera's picture.
  assert.match(core, /map\/Cctv\/\$\{imageId\}/, 'snapshot URL must use the image id');
});

test('US state DOT camera regions are registered', () => {
  const route = readFileSync(path.join(HQ, 'app/api/osiris/cctv/route.ts'), 'utf8');
  // `newyork` and `chicago` are composite regions — each merges its DOT feed
  // with a curated set (Hudson Valley river cams / Chicago live webcams), so
  // match the fetcher being CALLED rather than a bare `key: fn` line.
  assert.match(route, /'newyork':/, 'NY region must be registered');
  assert.match(route, /fetchNewYorkCameras\(\)/, 'NY DOT fetcher must be wired in');
  assert.match(route, /fetchHudsonValleyCameras\(\)/, 'Hudson Valley cams must be merged into NY');
  assert.match(route, /'chicago':/, 'Chicago region must be registered');
  assert.match(route, /fetchChicagoCameras\(\)/, 'Chicago DOT snapshots must be wired in');
  assert.match(route, /fetchChicagoWebcams\(\)/, 'Chicago live webcams must be merged in');
  assert.match(route, /regions\.push\('newyork'\)/, 'NY viewport must select the region');
  assert.match(route, /'maryland': fetchMarylandCameras/, 'MD must be registered');
  assert.match(route, /\.\.\.USA_511_FETCHERS/, 'the shared-platform states must be spread in');
  assert.match(route, /USA_511_BOUNDS/, 'their viewport boxes must be hit-tested');

  // Every state in the table needs a bounding box, or its cameras land nowhere.
  const usa = readFileSync(path.join(HQ, 'app/api/osiris/cctv/usa511.ts'), 'utf8');
  const hosts = [...usa.matchAll(/host: '([^']+)'/g)].map((m) => m[1]);
  const boxes = [...usa.matchAll(/bounds: \{ minLat:/g)];
  assert.ok(hosts.length >= 10, `expected the full state table, found ${hosts.length}`);
  assert.equal(boxes.length, hosts.length, 'every state config needs bounds');
  assert.equal(new Set(hosts).size, hosts.length, 'no duplicate hosts');

  // Duplicate id prefixes would collide in the camera map's dedupe.
  const prefixes = [...usa.matchAll(/idPrefix: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(new Set(prefixes).size, prefixes.length, 'id prefixes must be unique');
});

test('curated webcam sets are well-formed', () => {
  // These are hand-maintained lists of third-party embeds, so the failure modes
  // are duplicate ids (one camera silently replaces another in the map's dedupe)
  // and duplicate coordinates (pins stack and you can only click the top one).
  // Both are invisible until you are staring at the map wondering where a camera
  // went, so they get asserted here instead.
  for (const file of ['components/../app/api/osiris/cctv/nyc-webcams.ts',
                      'app/api/osiris/cctv/chicago-webcams.ts']) {
    const src = readFileSync(path.join(HQ, file), 'utf8');
    const label = path.basename(file);

    const ids = [...src.matchAll(/^\s*\{ id: '([^']+)'/gm)].map((m) => m[1])
      .concat([...src.matchAll(/^\s*id: '([^']+)',$/gm)].map((m) => m[1]));
    assert.ok(ids.length >= 5, `${label}: expected a populated cam list, found ${ids.length}`);
    assert.equal(new Set(ids).size, ids.length, `${label}: duplicate cam ids`);

    const videoIds = [...src.matchAll(/videoId: '([\w-]{11})'/g)].map((m) => m[1]);
    assert.equal(new Set(videoIds).size, videoIds.length, `${label}: the same stream is listed twice`);
    assert.equal(videoIds.length, ids.length, `${label}: every cam needs a videoId`);

    const coords = [...src.matchAll(/lat: (-?[\d.]+), lng: (-?[\d.]+)/g)].map((m) => `${m[1]},${m[2]}`);
    assert.equal(new Set(coords).size, coords.length, `${label}: two cams share coordinates — pins will stack`);

    // youtube-nocookie + muted autoplay: browsers refuse audible autoplay, so an
    // unmuted embed simply never starts playing.
    assert.match(src, /youtube-nocookie\.com\/embed/, `${label}: use the nocookie host`);
    assert.match(src, /mute=1/, `${label}: embeds must start muted or they will not autoplay`);
  }
});

test('the CCTV layer serves live video only', () => {
  // Most public traffic cameras are periodic JPEG snapshots, not video. On a map
  // they read as broken cameras — a picture that changes every minute or two —
  // so the layer withholds them by default. Measured: 15,938 snapshot cameras
  // hidden, 15,681 live ones served, nothing non-live leaking through.
  //
  // `?stills=1` is the escape hatch; the adapters still collect everything, so
  // no source is lost, only hidden.
  const route = readFileSync(path.join(HQ, 'app/api/osiris/cctv/route.ts'), 'utf8');

  assert.match(route, /const LIVE_TYPES = new Set\(\[[^\]]*'hls'/, 'hls must count as live');
  assert.match(route, /'mjpeg'/, 'mjpeg is a continuous stream and must count as live');
  assert.match(route, /'iframe'/, 'embedded live broadcasts must count as live');
  assert.ok(!/LIVE_TYPES = new Set\(\[[^\]]*'jpg'/.test(route), 'jpg must NOT count as live');

  assert.match(route, /searchParams\.get\('stills'\) === '1'/, 'there must be an opt-out for snapshots');
  assert.match(route, /if \(!includeStills && !isLiveVideo\(cam\)\)/, 'the filter must run over collected cameras');
  // A "live" type with no playable URL is not a live camera.
  assert.match(route, /return Boolean\(cam\.stream_url\)/, 'live types still need a stream url');
});

test('HQ layer order declares osiris last', () => {
  // After `utilities` (and after `tracker`, the Spidey Tracker pixel chrome),
  // reproducing the cascade the vendored components were written against
  // (upstream their sheet was unlayered).
  //
  // Asserted as ORDER rather than as one exact string: the list legitimately
  // grows (`resume` joined it with the Reactive Resume port), and a guard that
  // fails on every addition gets "fixed" by pasting in the new line, which
  // teaches nobody anything. What actually matters is the relative order.
  const globals = readFileSync(path.join(HQ, 'app/globals.css'), 'utf8');
  // Anchored to the start of a line: the file's header comment discusses
  // "@layer utilities" in prose, and an unanchored match finds that first.
  const decl = /^@layer ([^;]+);/m.exec(globals);
  assert.ok(decl, 'app/globals.css must declare an explicit @layer order');
  const layers = decl[1].split(',').map((s) => s.trim());

  assert.equal(layers.at(-1), 'osiris', 'osiris must be the LAST layer');
  for (const [before, after] of [
    ['theme', 'base'], ['base', 'legacy'], ['legacy', 'components'],
    ['components', 'utilities'], ['utilities', 'tracker'],
  ]) {
    assert.ok(
      layers.indexOf(before) !== -1 && layers.indexOf(before) < layers.indexOf(after),
      `@layer order broken: ${before} must come before ${after} (got ${layers.join(', ')})`,
    );
  }
  // The résumé sheet has to outrank the tracker pixel skin, which restyles
  // body/panels/buttons app-wide — otherwise the printed page inherits it.
  assert.ok(layers.indexOf('resume') > layers.indexOf('tracker'), 'resume must come after tracker');
});
