// Weather pure logic + the no-network guards. The live fetch path (Open-Meteo)
// is deliberately untested — it's an external service, same as the news feeds.
// HQ_DB must be set before db.js is imported (weather.js reads settings), hence
// the throwaway file + dynamic import.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-weather-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

const { db } = await import('../db.js');
const { describeWeather, parseLocation, pickResult, getWeatherByCoords, getSavedWeather } =
  await import('../lib/weather.js');

after(() => {
  try { db.close(); } catch { /* ignore */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('describeWeather maps WMO codes to labels', () => {
  assert.equal(describeWeather(0), 'Clear');
  assert.equal(describeWeather(2), 'Partly cloudy');
  assert.equal(describeWeather(3), 'Overcast');
  assert.equal(describeWeather(48), 'Fog');
  assert.equal(describeWeather(55), 'Drizzle');
  assert.equal(describeWeather(65), 'Rain');
  assert.equal(describeWeather(75), 'Snow');
  assert.equal(describeWeather(81), 'Rain showers');
  assert.equal(describeWeather(95), 'Thunderstorm');
  assert.equal(describeWeather(999), 'Cloudy'); // unknown -> safe default
});

test('parseLocation strips state + ZIP off the geocoder query', () => {
  // Open-Meteo's geocoder matches city name only, so "City ST ZIP" must reduce
  // to the bare city plus a region hint — the bug that made the temperature
  // silently vanish for a saved "Springfield IL 62704".
  assert.deepEqual(parseLocation('Springfield IL 62704'), { city: 'Springfield', hint: 'IL' });
  assert.deepEqual(parseLocation('Springfield, IL'), { city: 'Springfield', hint: 'IL' });
  assert.deepEqual(parseLocation('Springfield IL'), { city: 'Springfield', hint: 'IL' });
  assert.deepEqual(parseLocation('Springfield, Illinois'), { city: 'Springfield', hint: 'Illinois' });
  assert.deepEqual(parseLocation('Springfield'), { city: 'Springfield', hint: '' });
  assert.deepEqual(parseLocation('San Francisco, CA'), { city: 'San Francisco', hint: 'CA' });
  assert.deepEqual(parseLocation('London, UK'), { city: 'London', hint: 'UK' });
  // Multi-word cities must survive: only a real state abbreviation is peeled.
  assert.deepEqual(parseLocation('Kansas City'), { city: 'Kansas City', hint: '' });
  assert.deepEqual(parseLocation('Lake Charles LA'), { city: 'Lake Charles', hint: 'LA' });
  // A ZIP is only stripped when it trails other text; a lone one is left intact.
  assert.deepEqual(parseLocation('New York 10001'), { city: 'New York', hint: '' });
  assert.deepEqual(parseLocation('62704'), { city: '62704', hint: '' });
});

test('pickResult disambiguates city matches by region hint', () => {
  const results = [
    { name: 'Springfield', admin1: 'Illinois', country_code: 'US', latitude: 39.8, longitude: -89.6 },
    { name: 'Springfield', admin1: 'Massachusetts', country_code: 'US', latitude: 42.1, longitude: -72.6 },
  ];
  assert.equal(pickResult(results, 'IL').admin1, 'Illinois');            // abbreviation
  assert.equal(pickResult(results, 'Massachusetts').admin1, 'Massachusetts'); // full name
  assert.equal(pickResult(results, 'MA').admin1, 'Massachusetts');
  assert.equal(pickResult(results, '').admin1, 'Illinois');              // no hint -> top hit
  assert.equal(pickResult(results, 'ZZ').admin1, 'Illinois');            // no match -> top hit
  assert.equal(pickResult([], 'IL'), null);
});

test('getWeatherByCoords rejects bad coordinates without a network call', async () => {
  for (const [lat, lon] of [['x', '1'], [91, 0], [0, 181], [NaN, NaN]]) {
    const r = await getWeatherByCoords(lat, lon);
    assert.equal(r.available, false, `${lat},${lon} should be unavailable`);
  }
});

test('getSavedWeather asks for a location when none is set', async () => {
  // Fresh throwaway DB seeds weather_location = '' (DEFAULT_SETTINGS).
  const r = await getSavedWeather();
  assert.equal(r.available, false);
  assert.equal(r.needs_location, true);
});
