// The map's pop-ups show what ~40 outside services, scanned machines and ships
// say about themselves, on HQ's own page. This clicks every kind of dot with
// hostile text in EVERY field and looks at the markup that would be shown:
// nothing outside may become a tag, an attribute, a script or a link scheme.
//
// The handlers live inside a React effect in OsirisMap.tsx, so the test cuts
// that stretch out, compiles it, and runs it against a stand-in map.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const src = readFileSync(new URL('../../components/osiris/OsirisMap.tsx', import.meta.url), 'utf8');
const start = src.indexOf('// ── POPUP HELPER ──');
const end = src.indexOf('// ── Live News (opens feed viewer) ──');
const code = ts.transpileModule(src.slice(start, end), { compilerOptions: { target: 'ES2022' } }).outputText;

const EVIL = `'"><img src=x onerror=alert(1)><a href="javascript:alert(2)">`;
// Whatever the handler does with a field (shout it, round it, look inside it), it stays hostile.
const evil = () => Object.assign(new String(EVIL), { toFixed: () => EVIL, toLocaleString: () => EVIL });
const LISTS = new Set(['ports', 'vulns', 'hostnames', 'active_threats']);
const hostile = new Proxy({}, { get: (_, key) => (LISTS.has(key) ? JSON.stringify([EVIL, EVIL]) : evil()) });

function clickEverything(properties) {
  const handlers = [];
  const shown = [];
  const map = {
    on: (event, layer, fn) => { if (event === 'click') handlers.push([layer, fn]); },
    getCanvas: () => ({ style: {} }), flyTo() {}, getZoom: () => 5,
  };
  class Popup {
    setLngLat() { return this; }
    setHTML(html) { shown.push([this.layer, html]); return this; }
    addTo() { return this; }
    remove() {}
  }
  let layer;
  const maplibregl = { Popup: class extends Popup { layer = layer; } };
  new Function('map', 'maplibregl', 'popupRef', 'onEntityClick', code)(map, maplibregl, { current: null }, () => {});
  for (const [name, fn] of handlers) {
    layer = name;
    fn({ features: [{ properties, geometry: { coordinates: [10, 20] } }], lngLat: { lng: 10, lat: 20 } });
  }
  return { handlers, shown };
}

test('hostile text in every field of every pop-up stays text', () => {
  const { handlers, shown } = clickEverything(hostile);
  // Every kind of dot except the camera one, which opens a viewer instead.
  const silent = handlers.map(([l]) => l).filter((l) => !shown.some(([s]) => s === l));
  assert.deepEqual(silent, ['cctv-dots']);
  assert.ok(shown.length >= 25, `only ${shown.length} pop-ups were built`);

  for (const [layer, html] of shown) {
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/i, `${layer}: the hostile text is not even shown, so this proves nothing`);
    const tags = html.replace(/="[^"]*"/g, ''); // attribute values gone, whatever is left in < > is structure
    assert.doesNotMatch(tags, /<img|<[^>]*["']/i, `${layer}: outside text became markup`);
    assert.doesNotMatch(tags, /<(?!\/?(div|span|a|br|button)\b)/i, `${layer}: an unexpected tag`);
    assert.doesNotMatch(html.replace(/ href="[^"]*"/g, ''), /<[^>]*alert\(1\)/i, `${layer}: outside text inside a tag`);
    assert.doesNotMatch(html, /&lt;(div|span|br|button)/, `${layer}: a nested template is not tagged html, its markup shows as text`);
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) assert.match(href, /^(https:\/\/|#$)/, `${layer}: link to ${href}`);
    for (const [, js] of html.matchAll(/onclick="([^"]*)"/g)) {
      assert.match(js, /^window\.openOsirisIntel\(\{( \w+: '[\w.-]*',?)+ \}\)$/, `${layer}: outside text inside a script`);
    }
  }
});
