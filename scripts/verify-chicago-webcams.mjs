// Resolve candidate Chicago live-webcam URLs to a concrete, embeddable stream
// AND prove it is actually live right now.
//
// Listings advertise cams as "24/7 live" long after they have gone dark, so
// nothing goes into the curated set on a listing's say-so. For YouTube, the
// watch/live page carries the truth: a canonical videoId plus an explicit
// isLive / liveBroadcastDetails marker in its embedded JSON.
//
// Usage: node scripts/verify-chicago-webcams.mjs
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// The cams actually shipped in app/api/osiris/cctv/chicago-webcams.ts.
// Keep this list in step with that file: this is the maintenance check for
// "a Chicago tile says stream offline".
const YT_CANDIDATES = [
  ['Chicago Lakefront — LSD, Playpen, skyline', 'https://www.youtube.com/watch?v=RE8AufGLrT4'],
  ['Willis Tower Skydeck — downtown skyline', 'https://www.youtube.com/watch?v=O0UGT7AT3aw'],
  ['C&NW Power House — West Loop rail', 'https://www.youtube.com/watch?v=6M6rK0ssjYg'],
  ['Midway Airport — runway approach', 'https://www.youtube.com/watch?v=67BCsiW-1Io'],
  ['Midway Airport — airfield', 'https://www.youtube.com/watch?v=0ZzPWoeZzuI'],
];

const t = (p, ms) => Promise.race([p, new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), ms))]);

async function checkYouTube(label, url) {
  try {
    const r = await t(fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      redirect: 'follow',
    }), 20000);
    if (!r.ok) return { label, url, ok: false, why: `HTTP ${r.status}` };
    const html = await r.text();

    // Canonical video id — present once the /live handle resolves to a broadcast.
    const vid =
      html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/)?.[1] ||
      html.match(/"videoId":"([\w-]{11})"/)?.[1];
    if (!vid) return { label, url, ok: false, why: 'no video id (channel has no live broadcast)' };

    // Liveness markers. `isLive` is the reliable one; isLiveNow/liveBroadcastDetails corroborate.
    const isLive = /"isLive":true/.test(html) || /"isLiveNow":true/.test(html) ||
      /"liveBroadcastDetails":\{"isLiveNow":true/.test(html);
    if (!isLive) return { label, url, ok: false, why: 'video exists but is NOT live now', vid };

    const title = html.match(/<meta name="title" content="([^"]{3,120})"/)?.[1]
      || html.match(/"title":"([^"]{3,120})"/)?.[1] || label;

    return { label, url, ok: true, vid, title, embed: `https://www.youtube-nocookie.com/embed/${vid}?autoplay=1&mute=1` };
  } catch (e) {
    return { label, url, ok: false, why: e.message };
  }
}

const results = [];
for (const [label, url] of YT_CANDIDATES) results.push(await checkYouTube(label, url));

console.log('=== VERIFIED LIVE ===');
for (const r of results.filter((x) => x.ok)) {
  console.log(`  ${r.vid}  ${r.label}`);
  console.log(`     title: ${r.title.slice(0, 90)}`);
  console.log(`     embed: ${r.embed}`);
}
console.log(`  (${results.filter((x) => x.ok).length} live)`);

console.log('\n=== NOT USABLE ===');
for (const r of results.filter((x) => !x.ok)) console.log(`  ${r.label}: ${r.why}`);
