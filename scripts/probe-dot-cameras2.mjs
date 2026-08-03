// Probe the 31 US states OSIRIS does not yet cover, across the public camera
// API patterns that DOTs actually use. Prints which endpoint works per state so
// adapters can be grouped by pattern instead of written one at a time.
//
// Families tested:
//   A) 511 REST v2      /api/v2/get/cameras          (Ontario-style; some keyless)
//   B) ArcGIS FeatureServer query                    (Caltrans-style, usually open)
//   C) bespoke JSON endpoints found on each DOT site
//
// Usage: node scripts/probe-dot-cameras2.mjs
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** Candidate URLs per state, most-likely first. */
const CANDIDATES = {
  VA: [
    'https://511.vdot.virginia.gov/api/v2/get/cameras?format=json',
    'https://www.511virginia.org/api/v2/get/cameras?format=json',
  ],
  MN: ['https://511mn.org/api/v2/get/cameras?format=json'],
  IA: ['https://511ia.org/api/v2/get/cameras?format=json'],
  ND: ['https://511nd.gov/api/v2/get/cameras?format=json'],
  SD: ['https://511sd.com/api/v2/get/cameras?format=json'],
  NE: ['https://511.nebraska.gov/api/v2/get/cameras?format=json'],
  MT: ['https://roadreport.mdt.mt.gov/api/v2/get/cameras?format=json'],
  WY: ['https://wyoroad.info/api/v2/get/cameras?format=json'],
  NM: ['https://nmroads.com/api/v2/get/cameras?format=json'],
  VT: ['https://vt511.vermont.gov/api/v2/get/cameras?format=json'],
  NJ: ['https://511nj.org/api/v2/get/cameras?format=json'],
  RI: ['https://ri511.org/api/v2/get/cameras?format=json'],
  MA: ['https://mass511.com/api/v2/get/cameras?format=json'],
  WV: ['https://wv511.org/api/v2/get/cameras?format=json'],
  SC: ['https://511sc.org/api/v2/get/cameras?format=json'],
  KY: ['https://goky.ky.gov/api/v2/get/cameras?format=json'],
  TN: ['https://smartway.tn.gov/api/v2/get/cameras?format=json'],
  AL: ['https://algotraffic.com/api/v2/get/cameras?format=json', 'https://algotraffic.com/api/Cameras'],
  MS: ['https://www.mdottraffic.com/api/v2/get/cameras?format=json'],
  OK: ['https://oktraffic.org/api/v2/get/cameras?format=json'],
  KS: ['https://www.kandrive.gov/api/v2/get/cameras?format=json'],
  MO: ['https://traveler.modot.org/api/v2/get/cameras?format=json'],
  AR: ['https://www.idrivearkansas.com/api/v2/get/cameras?format=json'],
  CO: ['https://maps.cotrip.org/api/v2/get/cameras?format=json'],
  IN: ['https://511in.org/api/v2/get/cameras?format=json'],
  IL: ['https://www.travelmidwest.com/api/v2/get/cameras?format=json'],
  MI: [
    'https://mdotnetpublic.state.mi.us/drive/api/cameras',
    'https://511mi.org/api/v2/get/cameras?format=json',
  ],
  OH: ['https://publicapi.ohgo.com/api/v1/cameras'],
  TX: ['https://its.txdot.gov/ITS_WEB/FrontEnd/api/cameras'],
  OR: ['https://api.tripcheck.com/api/v1/cameras'],
  DE: [
    'https://tmc.deldot.gov/json/videocameras.json',
    'https://deldot.gov/api/v2/get/cameras?format=json',
  ],
};

// ArcGIS FeatureServers that publish DOT cameras openly.
const ARCGIS = {
  IA: 'https://gis.iowadot.gov/agsprod/rest/services/Traffic/Cameras/MapServer/0/query',
  MI: 'https://services9.arcgis.com/BjLTn2Ff1Q7yQ1FR/arcgis/rest/services/Cameras/FeatureServer/0/query',
  OH: 'https://services.arcgis.com/8U9ANLLzAAKuVo9j/arcgis/rest/services/Cameras/FeatureServer/0/query',
};

const t = (p, ms) => Promise.race([p, new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), ms))]);

/** Does this parsed JSON look like a list of cameras with coordinates? */
function assess(json) {
  const pick = (o) => Array.isArray(o) ? o
    : Array.isArray(o?.features) ? o.features
    : Array.isArray(o?.data) ? o.data
    : Array.isArray(o?.cameras) ? o.cameras
    : Array.isArray(o?.Cameras) ? o.Cameras
    : null;
  const arr = pick(json);
  if (!arr || arr.length === 0) return null;
  const s = arr[0];
  const flat = JSON.stringify(s).toLowerCase();
  const hasGeo = /"lat|latitude|"lon|longitude|geometry|"y"|"x"/.test(flat);
  const hasImg = /image|video|url|snapshot|m3u8|jpg/.test(flat);
  return { count: arr.length, hasGeo, hasImg, sampleKeys: Object.keys(s).slice(0, 10) };
}

async function tryUrl(url) {
  try {
    const r = await t(fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } }), 15000);
    if (!r.ok) return { url, status: r.status };
    const ct = r.headers.get('content-type') || '';
    if (!/json/i.test(ct)) return { url, status: r.status, note: 'not json (' + ct.split(';')[0] + ')' };
    const j = await r.json();
    const a = assess(j);
    return { url, status: r.status, ...(a ? { ok: true, ...a } : { note: 'json but no camera array' }) };
  } catch (e) {
    return { url, note: e.message === 'timeout' ? 'timeout' : 'unreachable' };
  }
}

const states = Object.keys(CANDIDATES);
const results = {};
const queue = [...states];

const workers = Array.from({ length: 6 }, async () => {
  while (queue.length) {
    const st = queue.shift();
    const urls = [...(CANDIDATES[st] || [])];
    if (ARCGIS[st]) urls.push(`${ARCGIS[st]}?where=1%3D1&outFields=*&f=json&resultRecordCount=5`);
    const attempts = [];
    for (const u of urls) {
      const r = await tryUrl(u);
      attempts.push(r);
      if (r.ok) break; // first win is enough
    }
    results[st] = attempts;
  }
});
await Promise.all(workers);

const wins = [], fails = [];
for (const st of states) {
  const hit = (results[st] || []).find((r) => r.ok);
  if (hit) wins.push([st, hit]); else fails.push([st, results[st]]);
}

console.log('=== WORKING ENDPOINTS ===');
for (const [st, h] of wins.sort((a, b) => b[1].count - a[1].count)) {
  console.log(`  ${st}  ${String(h.count).padStart(5)} recs  geo=${h.hasGeo} img=${h.hasImg}`);
  console.log(`      ${h.url}`);
  console.log(`      keys: ${h.sampleKeys.join(', ')}`);
}
console.log(`\n  working: ${wins.length} of ${states.length}`);

console.log('\n=== NO LUCK (last error per state) ===');
for (const [st, attempts] of fails) {
  const last = attempts[attempts.length - 1] || {};
  console.log(`  ${st}: ${last.note || 'HTTP ' + last.status}`);
}
