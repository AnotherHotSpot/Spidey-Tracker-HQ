// The map under the console: OpenFreeMap's "dark" style. No key, no account. (Until
// v1.6.2 it was CARTO's dark matter, which refuses a request without a key now.)
//
// As it comes it is nearly black on black, and it names every place twice. So it gets
// the old map's colours, and one name per place, in English. A layer they rename one
// day just keeps its own colour.
export const BASEMAP = 'https://tiles.openfreemap.org/styles/dark';

const NAME = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
const HALO = 'rgba(0,0,0,0.8)';
const town = (color, size) => ({ paint: { 'text-color': color, 'text-halo-color': HALO }, layout: { 'text-transform': 'none', 'text-size': size } });
// Their style asks for the dot beside a town under a name their picture sheet does not have.
const dotted = (t) => ({ ...t, layout: { ...t.layout, 'icon-image': ['step', ['zoom'], 'circle_11', 8, ''] } });
const line = (color, more) => ({ paint: { 'line-color': color }, ...more });

const LIFT = {
  water: { paint: { 'fill-color': '#2c353c' } },
  waterway: line('#3a4c58'),
  landcover_wood: { layout: { visibility: 'none' } }, // drawn with a picture that is not there either
  building: { paint: { 'fill-color': '#262626', 'fill-outline-color': '#0e0e0e' } },
  'aeroway-area': { paint: { 'fill-color': '#141414' } },
  'aeroway-taxiway': line('#26282e'),
  'aeroway-runway': line('#26282e'),
  highway_path: line('#2c2f39'),
  // As they come the streets keep their full width from far away: a grey smear over a city.
  highway_minor: { paint: { 'line-color': '#343947', 'line-width': ['interpolate', ['exponential', 1.55], ['zoom'], 9, 0.4, 13, 1.8, 20, 20] } },
  highway_major_casing: { paint: { 'line-color': '#1a1a1a', 'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 10, 1.4, 14, 4.6, 20, 23] } },
  highway_major_inner: { paint: { 'line-color': '#414758', 'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 10, 0.8, 14, 3.4, 20, 20] } },
  highway_major_subtle: line('#2f323b'),
  highway_motorway_casing: line('#1a1a1a'),
  highway_motorway_inner: line('#55585f'),
  highway_motorway_subtle: line('#26282e'),
  railway: line('#1f1f1f'),
  railway_minor: line('#1f1f1f'),
  railway_transit: line('#1f1f1f'),
  boundary_state: line('#5c5c66', { minzoom: 4 }),
  'boundary_country_z0-4': line('#5c5e5e'),
  'boundary_country_z5-': line('#6e7274'),
  water_name: { paint: { 'text-color': '#7f929d', 'text-halo-color': HALO } },
  highway_name_other: { paint: { 'text-color': '#a8a8a8', 'text-halo-color': '#111' }, layout: { 'text-transform': 'none' } },
  highway_name_motorway: { paint: { 'text-color': '#a8a8a8' } },
  place_other: town('#8f9499', 10),
  place_suburb: town('#8f9499', 10),
  place_village: town('#a5a9ad', 11),
  place_town: dotted(town('#c0c6d2', 12)),
  place_city: dotted(town('#c6d3dc', 13)),
  place_city_large: { ...dotted(town('#e4ecf2', 15)), minzoom: 4 },
  place_state: { paint: { 'text-color': '#8fa1a6' }, minzoom: 5 },
  place_country_other: { paint: { 'text-color': '#9eb6bd' } },
  place_country_minor: { paint: { 'text-color': '#9eb6bd' } },
  place_country_major: { paint: { 'text-color': '#9eb6bd' } },
};

export function lift(style) {
  // Their style also names relief pictures that none of its layers draws. MapLibre loads
  // such a source with the next animation frame, "load" waits for it, and the console's
  // pins wait for "load": in a window without frames for ever.
  const drawn = new Set(style.layers.map((l) => l.source));
  return {
    ...style,
    sources: Object.fromEntries(Object.entries(style.sources).filter(([id]) => drawn.has(id))),
    layers: style.layers.map((l) => {
      const { paint, layout, ...rest } = LIFT[l.id] ?? {};
      const names = JSON.stringify(l.layout?.['text-field'] ?? '').includes('name');
      return { ...l, ...rest, paint: { ...l.paint, ...paint }, layout: { ...l.layout, ...layout, ...(names && { 'text-field': NAME }) } };
    }),
  };
}

// Without a style MapLibre never reports "load", and the console's own pins wait for
// that. So when their server does not answer, the pins lie on plain dark instead.
// (An address, because MapLibre holds a style given as an object back until the next
// animation frame, and an Electron window may never have one. See OsirisMap.tsx.)
export const PLAIN = `data:application/json,${encodeURIComponent(JSON.stringify({
  version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#0c0c0c' } }],
}))}`;

// The server has one family, Noto Sans, and the console's own labels name others.
// One in a font it does not have is drawn in a font of this PC, which looks out of place.
export const mapRequest = (url, type) => ({
  url: type === 'Glyphs' ? url.replace(/\/fonts\/[^/]+\//, (font) => `/fonts/Noto Sans ${/bold/i.test(font) ? 'Bold' : 'Regular'}/`) : url,
});
