// The map under the console: OpenFreeMap's dark style with the old map's colours.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PLAIN, lift, mapRequest } from '../../lib/osiris/basemap.js';
import ts from 'typescript';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

test('the map gets the old colours and one name per place, and nothing else changes', () => {
  const twice = ['case', ['has', 'name:nonlatin'], ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']], ['get', 'name']];
  const style = {
    version: 8,
    sources: { ne2_shaded: { type: 'raster', tiles: ['https://tiles.openfreemap.org/ne2sr/{z}/{x}/{y}.png'] }, openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    layers: [
      { id: 'water', type: 'fill', source: 'openmaptiles', paint: { 'fill-antialias': false, 'fill-color': 'rgb(27,27,29)' } },
      { id: 'place_city', type: 'symbol', maxzoom: 14, layout: { 'text-field': twice, 'text-font': ['Noto Sans Regular'] }, paint: {} },
      { id: 'highway_name_motorway', type: 'symbol', layout: { 'text-field': ['to-string', ['get', 'ref']] } },
      { id: 'a_layer_they_add_one_day', type: 'line', paint: { 'line-color': '#123456' } },
    ],
  };
  const before = structuredClone(style);
  const [water, city, road, unknown] = lift(style).layers;
  assert.deepEqual(style, before, 'the style it was handed is left alone');
  assert.deepEqual(Object.keys(lift(style).sources), ['openmaptiles'], 'what no layer draws only holds the pins up');
  assert.deepEqual(water.paint, { 'fill-antialias': false, 'fill-color': '#2c353c' });
  assert.equal(city.layout['text-field'][0], 'coalesce', 'one name, not "Pleven / the same in Cyrillic"');
  assert.deepEqual(city.layout['text-font'], ['Noto Sans Regular']);
  assert.equal(city.maxzoom, 14);
  assert.deepEqual(road.layout['text-field'], ['to-string', ['get', 'ref']], 'a road number is not a place name');
  assert.deepEqual(unknown, { ...before.layers[3], layout: {} });
});

// The pins wait for a style and for nothing else. "load" and "idle" wait for the tiles.
test('without the background map the console still gets a style for its pins', async () => {
  const plain = await (await fetch(PLAIN)).json(); // an address that holds its own answer
  assert.deepEqual([plain.version, plain.sources, plain.layers.map((l) => l.type)], [8, {}, ['background']], 'nothing in it asks the server');
  const map = read('components/osiris/OsirisMap.tsx');
  assert.match(map, /map\.on\('error', [\s\S]{0,400}if \(!map\.getStyle\(\)\) map\.setStyle\(PLAIN, \{ diff: false \}\);/);
  assert.match(map, /map\.once\('style\.load', /);
  assert.doesNotMatch(map, /map\.on(ce)?\('(load|idle)'/);
});

// The free font server has Noto Sans Regular and Bold and answers 404 for anything
// else. MapLibre then leaves the label out: no error on the screen, just no text.
test('every label the console draws asks for a font the server has', () => {
  const map = read('components/osiris/OsirisMap.tsx');
  const stacks = [...map.matchAll(/'text-font': \[([^\]]+)\]/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((f) => f[1]).join(','));
  assert.ok(stacks.length > 15);
  // MapLibre's own answer to a label that names no font.
  for (const stack of [...stacks, 'Open Sans Regular,Arial Unicode MS Regular']) {
    const { url } = mapRequest(`https://tiles.openfreemap.org/fonts/${stack}/0-255.pbf`, 'Glyphs');
    assert.equal(url, `https://tiles.openfreemap.org/fonts/Noto Sans ${stack.includes('Bold') ? 'Bold' : 'Regular'}/0-255.pbf`);
  }
  const tile = 'https://tiles.openfreemap.org/planet/20261220/3/4/2.pbf';
  assert.deepEqual(mapRequest(tile, 'Tile'), { url: tile });
});

test('the map needs no key and names its makers', () => {
  const map = read('components/osiris/OsirisMap.tsx');
  const console_ = read('components/osiris/OsirisConsole.tsx');
  assert.doesNotMatch(map + read('lib/osiris/basemap.js'), /cartocdn|proxy-tiles|api_?key/i);
  assert.match(map, /map\.setStyle\(BASEMAP, \{ transformStyle/);
  for (const maker of ['openfreemap.org', 'openmaptiles.org', 'openstreetmap.org/copyright']) assert.ok(console_.includes(maker), maker);
  assert.match(console_, /<Credits \/>/);
});

// MapLibre holds the source of a layer that was just added or switched until the next
// frame. Pins handed over before that are drawn, but a click on them is not felt.
test('pins are handed to the map after the next frame, and only the newest', () => {
  const src = read('components/osiris/OsirisMap.tsx');
  const at = src.indexOf('const setGeo = ');
  const code = ts.transpileModule(src.slice(at, src.indexOf('}, []);', at) + 7), { compilerOptions: { target: 'ES2022' } }).outputText;
  const given = [];
  let frame, asked = 0;
  const map = {
    getSource: (id) => id !== 'gone' && { setData: (d) => given.push([id, d.features]) },
    once: (event, fn) => { assert.equal(event, 'render'); frame = fn; },
    triggerRepaint() { asked++; },
  };
  const setGeo = new Function('useCallback', 'mapRef', 'waiting', `${code}; return setGeo;`)((f) => f, { current: map }, { current: new Map() });
  setGeo('flights', [1]); setGeo('cctv', [2]); setGeo('flights', [3]); setGeo('gone', [4]);
  assert.deepEqual(given, [], 'nothing before the frame');
  assert.equal(asked, 3, 'a frame is asked for every time: one that failed is not drawn again by itself');
  frame();
  assert.deepEqual(given, [['flights', [3]], ['cctv', [2]]]);
  setGeo('flights', [5]); frame();
  assert.deepEqual(given.at(-1), ['flights', [5]]);
  assert.doesNotMatch(src, /getSource\('scan-targets'\)/, 'the scanned machines go the same way');
});
