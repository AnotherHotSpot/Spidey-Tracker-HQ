// Current-conditions weather for the Today header. Like backend/lib/news.js,
// this is a deliberate, isolated exception to HQ's offline rule: keyless GETs to
// Open-Meteo's public API (no account, no API key, no tracking params). A failed
// fetch degrades to the last cached reading, or an { available:false } stub —
// never an error page.
//
// Two ways in: precise browser coordinates (?lat&lon from the Geolocation API)
// or the saved `weather_location` city name, which we geocode once (also
// keyless) and cache for a day. Conditions are cached per location+unit in the
// runtime singleton so the Next route graph and the server graph share one copy
// (see backend/runtime.js for why that matters).
import { singleton } from '../runtime.js';
import { getSetting } from '../db.js';

export const TTL_MS = 15 * 60 * 1000;       // refetch conditions at most every 15 min
const GEO_TTL_MS = 24 * 60 * 60 * 1000;      // a city's coordinates don't move
const FETCH_TIMEOUT_MS = 10000;

const store = singleton('weather.store', () => ({
  wx: new Map(),   // locationKey -> { data, fetchedAt, refreshing }
  geo: new Map(),  // cityName(lower) -> { coords }|{ miss:true } + fetchedAt
}));

// WMO weather-interpretation code -> short human label. Pure + exported so the
// mapping is unit-tested without touching the network; the client picks the
// matching icon from the same numeric code (see components/pages/Today.jsx).
export function describeWeather(code) {
  if (code === 0) return 'Clear';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code >= 85 && code <= 86) return 'Snow showers';
  if (code === 95) return 'Thunderstorm';
  if (code === 96 || code === 99) return 'Thunderstorm, hail';
  return 'Cloudy';
}

const unitPref = () => (String(getSetting('weather_unit', 'f')).toLowerCase() === 'c' ? 'c' : 'f');

async function httpJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'user-agent': 'HQ/1.0 (personal dashboard; weather)' },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

async function fetchConditions(lat, lon, label, unit) {
  const tempUnit = unit === 'c' ? 'celsius' : 'fahrenheit';
  const windUnit = unit === 'c' ? 'kmh' : 'mph';
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m` +
    `&temperature_unit=${tempUnit}&wind_speed_unit=${windUnit}&timezone=auto`;
  const c = (await httpJson(url)).current || {};
  return {
    available: true,
    label: label || null,
    temp: Math.round(c.temperature_2m),
    feels_like: Math.round(c.apparent_temperature),
    humidity: c.relative_humidity_2m ?? null,
    wind: c.wind_speed_10m != null ? Math.round(c.wind_speed_10m) : null,
    code: c.weather_code ?? 3,
    is_day: c.is_day !== 0,
    description: describeWeather(c.weather_code ?? 3),
    unit: unit === 'c' ? 'C' : 'F',
    wind_unit: unit === 'c' ? 'km/h' : 'mph',
    fetched_at: Date.now(),
  };
}

// US state/territory abbreviations -> the full names Open-Meteo returns in a
// result's `admin1`. Open-Meteo's geocoder matches on CITY NAME ONLY — passing
// "Springfield, IL" or "Springfield IL 62704" returns zero results — so we strip the
// state and ZIP off the query and use them to pick the right city among the
// matches instead. That "no results -> geocode throws -> widget shows nothing"
// path is exactly what makes a perfectly reasonable "City ST ZIP" input look
// like the temperature is broken.
const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan',
  MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee',
  TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

// Split free text like "Springfield, IL 62704" into the bare city the geocoder can
// actually match, plus a region hint (state or country) we disambiguate with.
// Pure + exported for tests. Multi-word cities survive because a trailing token
// is only peeled off when it's a known state abbreviation: "Kansas City" keeps
// its "City", while "Lake Charles LA" correctly drops the "LA".
export function parseLocation(input) {
  const s = String(input || '')
    .trim()
    .replace(/\s+/g, ' ')
    // Drop a trailing ZIP / postal number (needs a separator, so a bare "62704"
    // is left intact — the geocoder resolves lone ZIPs on its own).
    .replace(/[,\s]+\d{4,10}(-\d{4})?$/, '')
    .trim();
  const comma = s.indexOf(',');
  if (comma >= 0) {
    return { city: s.slice(0, comma).trim() || s, hint: s.slice(comma + 1).trim() };
  }
  const m = s.match(/^(.+?)\s+([A-Za-z]{2})$/);
  if (m && US_STATES[m[2].toUpperCase()]) return { city: m[1].trim(), hint: m[2] };
  return { city: s, hint: '' };
}

// Among geocoder results for a city name, pick the one matching the region hint
// (state abbreviation/full name, or country code/name); fall back to the top
// result when there's no hint or nothing matches. Pure + exported for tests.
export function pickResult(results, hint) {
  if (!results?.length) return null;
  const h = String(hint || '').trim().toLowerCase();
  if (!h) return results[0];
  const full = (US_STATES[h.toUpperCase()] || '').toLowerCase();
  return (
    results.find((r) => {
      const admin1 = (r.admin1 || '').toLowerCase();
      return (
        admin1 === h ||
        (full && admin1 === full) ||
        (r.country_code || '').toLowerCase() === h ||
        (r.country || '').toLowerCase() === h
      );
    }) || results[0]
  );
}

// City name -> coordinates via Open-Meteo's keyless geocoder. Cached for a day
// (including misses, so a typo doesn't re-hit the network every refresh).
async function geocode(name) {
  const key = name.trim().toLowerCase();
  const hit = store.geo.get(key);
  if (hit && Date.now() - hit.fetchedAt < GEO_TTL_MS) {
    if (hit.miss) throw new Error('location not found');
    return hit.coords;
  }
  const { city, hint } = parseLocation(name);
  const j = await httpJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10&language=en&format=json`
  );
  const r = pickResult(j.results, hint);
  if (!r) {
    store.geo.set(key, { miss: true, fetchedAt: Date.now() });
    throw new Error('location not found');
  }
  const coords = {
    lat: r.latitude,
    lon: r.longitude,
    label: [r.name, r.admin1, r.country_code].filter(Boolean).join(', '),
  };
  store.geo.set(key, { coords, fetchedAt: Date.now() });
  return coords;
}

// Cache-first read with a single in-flight refresh per key (backend/lib/news.js
// model): within TTL every caller gets the cached reading untouched; past TTL a
// stale reading is served immediately while one background refresh replaces it.
async function cached(key, producer) {
  let c = store.wx.get(key);
  if (!c) { c = { data: null, fetchedAt: 0, refreshing: null }; store.wx.set(key, c); }
  const stale = Date.now() - c.fetchedAt > TTL_MS;
  if (stale && !c.refreshing) {
    c.refreshing = producer()
      .then((data) => { c.data = data; c.fetchedAt = Date.now(); })
      .catch((e) => { console.warn('[weather] refresh failed:', e.message); })
      .finally(() => { c.refreshing = null; });
    // Nothing cached yet (first hit after boot) — wait so first paint isn't empty.
    if (!c.data) await c.refreshing;
  }
  return c.data || { available: false, error: 'unavailable' };
}

/** Conditions for explicit browser coordinates (Geolocation API). */
export async function getWeatherByCoords(lat, lon) {
  const nlat = Number(lat), nlon = Number(lon);
  if (!Number.isFinite(nlat) || !Number.isFinite(nlon) || Math.abs(nlat) > 90 || Math.abs(nlon) > 180) {
    return { available: false, error: 'bad coordinates' };
  }
  const unit = unitPref();
  const key = `c:${nlat.toFixed(2)},${nlon.toFixed(2)}:${unit}`;
  return cached(key, () => fetchConditions(nlat, nlon, null, unit));
}

/** Conditions for the saved `weather_location` city, or a needs-location stub. */
export async function getSavedWeather() {
  const name = String(getSetting('weather_location', '') || '').trim();
  if (!name) return { available: false, needs_location: true };
  const unit = unitPref();
  const key = `n:${name.toLowerCase()}:${unit}`;
  return cached(key, async () => {
    const { lat, lon, label } = await geocode(name);
    return fetchConditions(lat, lon, label, unit);
  });
}
