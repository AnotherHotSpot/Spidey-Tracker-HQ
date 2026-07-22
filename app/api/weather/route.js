import { getWeatherByCoords, getSavedWeather } from '@/backend/lib/weather';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/weather[?lat=&lon=] — current conditions for the Today header.
// With coordinates (from the browser Geolocation API) it uses them directly;
// without, it falls back to the saved `weather_location` setting. Serving is
// cache-first and never throws — see backend/lib/weather.js for the refresh model.
export async function GET(req) {
  const { lat, lon } = q(req);
  const data =
    lat != null && lon != null
      ? await getWeatherByCoords(lat, lon)
      : await getSavedWeather();
  return json(data);
}
