// Find and verify LIVE New York City area webcams.
//
// Same discipline as the Chicago set: nothing ships on a listing's say-so.
// Each candidate is resolved and checked against YouTube's own `isLive` marker,
// then filtered to actual fixed CAMERAS — news channels, music/ambience streams
// and nature cams are rejected even when they are genuinely live.
//
// Usage: node scripts/verify-nyc-webcams.mjs
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const QUERIES = [
  'new york city live cam', 'nyc live webcam 24/7', 'times square live cam',
  'brooklyn bridge live cam', 'manhattan skyline live cam', 'new york harbor live cam',
  'george washington bridge live cam', 'statue of liberty live cam',
];

// Live but NOT a fixed webcam — broadcast news, music/ambience, wildlife.
const NOT_A_CAMERA = /news|eyewitness|abc7|abc 7|news ?12|jazz|lofi|lo-fi|ambience|asmr|music|radio|osprey|eagle|falcon|bird ?cam|nest ?cam|podcast|highlights/i;
// Must plausibly be NYC-area.
const NYC = /new york|nyc|manhattan|brooklyn|queens|bronx|staten|times square|hudson|east river|harbor|harlem|gwb|george washington|statue of liberty|empire state|central park|jersey city|hoboken|weehawken|lincoln harbor/i;

const t = (p, ms) => Promise.race([p, new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), ms))]);

async function search(q) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgJAAQ%253D%253D`;
  try {
    const r = await t(fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } }), 20000);
    if (!r.ok) return [];
    const h = await r.text();
    return [...new Set([...h.matchAll(/"videoId":"([\w-]{11})"/g)].map((m) => m[1]))];
  } catch { return []; }
}

async function check(id) {
  try {
    const r = await t(fetch(`https://www.youtube.com/watch?v=${id}`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    }), 20000);
    if (!r.ok) return null;
    const h = await r.text();
    const live = /"isLive":true/.test(h) || /"isLiveNow":true/.test(h);
    const title = (h.match(/<meta name="title" content="([^"]{3,140})"/)?.[1] || '')
      .replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    return { id, live, title };
  } catch { return null; }
}

const ids = new Set();
for (const q of QUERIES) for (const id of await search(q)) ids.add(id);
console.log(`candidates found: ${ids.size}\n`);

const keep = [], rejected = [];
for (const id of ids) {
  const r = await check(id);
  if (!r || !r.title) continue;
  if (!r.live) { rejected.push(`${id}  not live        ${r.title.slice(0, 60)}`); continue; }
  if (NOT_A_CAMERA.test(r.title)) { rejected.push(`${id}  not a camera    ${r.title.slice(0, 60)}`); continue; }
  if (!NYC.test(r.title)) { rejected.push(`${id}  not NYC         ${r.title.slice(0, 60)}`); continue; }
  keep.push(r);
}

console.log('=== VERIFIED LIVE NYC CAMERAS ===');
for (const r of keep) console.log(`  ${r.id}  ${r.title.slice(0, 88)}`);
console.log(`  (${keep.length} usable)\n`);

console.log('=== REJECTED ===');
for (const r of rejected.slice(0, 30)) console.log('  ' + r);
