// Re-verify the curated worldwide YouTube cams in app/api/osiris/cctv/worldcams.ts.
//
// Curated live streams rot: a channel ends a broadcast or disables embedding and
// the map tile shows "Video unavailable". This resolves every YouTube id and
// asserts YouTube's own live + embeddable markers, printing the ones to prune.
//
//   node scripts/verify-worldcams.mjs          # check all
//   node scripts/verify-worldcams.mjs --bad    # print only the dead/unplayable
//
// Mirrors scripts/verify-chicago-webcams.mjs / verify-nyc-webcams.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, '..', 'app', 'api', 'osiris', 'cctv', 'worldcams.ts');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const badOnly = process.argv.includes('--bad');

const src = fs.readFileSync(FILE, 'utf8');
const ids = [...src.matchAll(/videoId:\s*'([A-Za-z0-9_-]{11})'/g)].map((m) => m[1]);

async function verify(id) {
  const out = { id, embeddable: false, live: false, play: '' };
  try {
    const o = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`, {
      headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000),
    });
    out.embeddable = o.status === 200;
  } catch { /* ignore */ }
  try {
    const w = await fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, {
      headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000),
    });
    const html = await w.text();
    out.live = /"isLiveNow":true/.test(html) || /hlsManifestUrl/.test(html);
    const ps = html.match(/"playabilityStatus":\{"status":"([A-Z_]+)"/);
    out.play = ps ? ps[1] : '';
  } catch { /* ignore */ }
  // Good = embeddable AND playable (OK). Live is a bonus (24/7 cams flip on/off).
  out.good = out.embeddable && out.play === 'OK';
  return out;
}

const results = [];
let i = 0;
async function worker() { while (i < ids.length) { results.push(await verify(ids[i++])); } }
await Promise.all(Array.from({ length: 6 }, worker));

const bad = results.filter((r) => !r.good);
for (const r of results) {
  if (badOnly && r.good) continue;
  console.log(`${r.good ? 'OK  ' : 'BAD '} ${r.id}  embed=${r.embeddable ? 1 : 0} live=${r.live ? 1 : 0} play=${r.play || '-'}`);
}
console.log(`\n${results.length} ids | good=${results.length - bad.length} | prune=${bad.length}`);
if (bad.length) {
  console.log('Prune these ids from worldcams.ts:', bad.map((b) => b.id).join(' '));
  process.exitCode = 1;
}
