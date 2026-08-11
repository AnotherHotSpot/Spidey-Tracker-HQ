import type { CctvCamera } from './types';
import { stealthFetch } from '@/lib/osiris/stealthFetch';

/**
 * OSIRIS — Taiwan THB (Highway Bureau) CCTV.
 *
 * The THB app exposes two public camera feeds, and — the correction that matters
 * — the `html` field on each record is a **live MJPEG stream** (content-type
 * `multipart/x-mixed-replace`), NOT a JPEG snapshot. The old adapter appended
 * `/snapshot` and served it as a still, so ~3,900 genuine live-video cameras
 * were mislabeled and then hidden by the live-video-only filter. MJPEG plays
 * directly in an <img> (no CORS needed, HTTPS so no mixed-content), so we serve
 * `html` verbatim as `stream_type: 'mjpeg'`.
 *
 *   /services/cctv/freeway  — national freeways (國道), ~1,780
 *   /services/cctv/thb      — provincial/county highways (省道), ~2,168
 *
 * No API key. Curated Taiwan YouTube cams live in ./worldcams.ts.
 */

// Rough city boxes for a friendlier label than the raw stake number.
function cityFor(lat: number, lng: number): string {
  if (lat > 24.9 && lat < 25.2 && lng > 121.4 && lng < 121.7) return 'Taipei';
  if (lat > 24.0 && lat < 24.3 && lng > 120.5 && lng < 120.9) return 'Taichung';
  if (lat > 22.5 && lat < 22.8 && lng > 120.1 && lng < 120.5) return 'Kaohsiung';
  if (lat > 22.9 && lat < 23.1 && lng > 120.1 && lng < 120.3) return 'Tainan';
  if (lat > 24.7 && lat < 25.0 && lng > 121.0 && lng < 121.5) return 'Taoyuan';
  if (lat > 24.7 && lat < 25.0 && lng > 121.5 && lng < 122.0) return 'New Taipei';
  if (lat > 23.3 && lat < 23.6 && lng > 120.3 && lng < 120.6) return 'Chiayi';
  if (lat > 23.8 && lat < 24.1 && lng > 120.6 && lng < 121.0) return 'Changhua';
  if (lat > 24.7 && lat < 24.9 && lng > 121.6 && lng < 122.0) return 'Yilan';
  if (lat > 23.9 && lat < 24.2 && lng > 121.4 && lng < 121.7) return 'Hualien';
  return 'Taiwan';
}

async function fetchTHBFeed(path: string, source: string): Promise<CctvCamera[]> {
  try {
    const res = await stealthFetch(`https://thbapp.thb.gov.tw/services/cctv/${path}`, {
      signal: AbortSignal.timeout(20000), headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data
      .filter((c: any) => c.gisy && c.gisx && c.html && /^https?:\/\//.test(c.html))
      .map((c: any) => {
        const lat = parseFloat(c.gisy), lng = parseFloat(c.gisx);
        return {
          id: `tw-thb-${String(c.id || c.stakenumber).replace(/[^a-zA-Z0-9]/g, '-')}`,
          lat, lng,
          name: c.stakenumber || c.id || 'THB Camera',
          city: cityFor(lat, lng),
          country: 'Taiwan',
          stream_url: c.html,
          stream_type: 'mjpeg' as const,
          source,
        };
      })
      .filter((c: CctvCamera) => Number.isFinite(c.lat) && Number.isFinite(c.lng));
  } catch { return []; }
}

export async function fetchTaiwanCameras(): Promise<CctvCamera[]> {
  const [freeway, provincial] = await Promise.all([
    fetchTHBFeed('freeway', 'THB Freeway Bureau (國道)'),
    fetchTHBFeed('thb', 'THB Highway Bureau (省道)'),
  ]);
  return [...freeway, ...provincial];
}
