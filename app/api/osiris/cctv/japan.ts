import type { CctvCamera } from './types';

/**
 * Japan CCTV Cameras
 * Sources:
 *  - YouTube 24/7 live streams (Shibuya, Tokyo Tower, Mt. Fuji, etc.)
 *  - Japan MLIT River Monitoring (cam.river.go.jp) — Tokyo/Yokohama area
 *  - Known public webcams across Japan
 */

const JAPAN_CAMERAS: CctvCamera[] = [
  // ── YouTube Live Streams ──
  // Removed: 15 of these 18 inline ids had gone dead (render "Video unavailable").
  // The three that were still live (Shibuya/Kabukicho/Arashiyama) moved to the
  // single verified set in ./worldcams.ts. The MLIT river snapshot cams below are
  // unaffected (they are JPEG snapshots, hidden by the live-video-only filter).

  // ── Japan MLIT River Monitoring System (cam.river.go.jp) — Direct image feeds ──
  // These are public government cameras that refresh every ~60 seconds
  {
    id: 'jp-river-aoba-meguro', lat: 35.649111, lng: 139.693419,
    name: 'Aoba Platform, Meguro Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329015.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-asayama-bridge', lat: 35.536928, lng: 139.498187,
    name: 'Asayama Bridge', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303585018.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-atago-shirane', lat: 35.47929, lng: 139.552883,
    name: 'Atago-Shirane Bridge', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303585047.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-banri-bridge', lat: 35.463406, lng: 139.622166,
    name: 'Banri Bridge, Karasido River', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/103585088.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-bentenjima', lat: 35.639903, lng: 139.887903,
    name: 'Bentenjima Bridge, Urayasu', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/103073090.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-expressway7', lat: 35.698164, lng: 139.859811,
    name: 'Capital Expressway 7, Arakawa', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281005.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-denenchofu', lat: 35.582931, lng: 139.672006,
    name: 'Denenchofu Water Level Station', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/cctv_130001_31C03351.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-denenchofu-ota', lat: 35.589261, lng: 139.665769,
    name: 'Denenchofu Station, Ota Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320032.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-ebara-pond', lat: 35.627906, lng: 139.716111,
    name: 'Ebara Regulation Pond, Shinagawa', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329016.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-futako-tamagawa', lat: 35.610458, lng: 139.629478,
    name: 'Futako Tamagawa Rise Tower, Setagaya', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320007.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-hachiman', lat: 35.41315, lng: 139.628097,
    name: 'Hachiman Bridge', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303585121.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-heiwa', lat: 35.46374, lng: 139.588114,
    name: 'Heiwa Bridge, Karasido River', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/103585089.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tamagawa-green', lat: 35.585, lng: 139.668,
    name: 'Tamagawa Green Area Office, Ota Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/cctv_130001_31C03399.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-shino-bridge', lat: 35.651, lng: 139.746,
    name: 'Shī-no-Bridge, Minato Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329013.jpg', source: 'MLIT river.go.jp',
  },
  // Additional known Tokyo river monitoring cams (MLIT cam IDs from public listings)
  {
    id: 'jp-river-edogawa-1', lat: 35.7088, lng: 139.8772,
    name: 'Edogawa River Upstream', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281001.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-edogawa-2', lat: 35.7152, lng: 139.8690,
    name: 'Edogawa River Komatsugawa', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281002.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-arakawa-1', lat: 35.7931, lng: 139.7195,
    name: 'Arakawa River, Kita Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281003.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-arakawa-2', lat: 35.7500, lng: 139.7855,
    name: 'Arakawa River, Adachi Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281004.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tamagawa-1', lat: 35.5950, lng: 139.6500,
    name: 'Tama River, Ota Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320001.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tamagawa-2', lat: 35.6020, lng: 139.6350,
    name: 'Tama River, Setagaya Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320002.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tamagawa-4', lat: 35.6200, lng: 139.6100,
    name: 'Tama River, Komae', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320004.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tamagawa-5', lat: 35.6350, lng: 139.5900,
    name: 'Tama River, Chofu', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320005.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tamagawa-6', lat: 35.6450, lng: 139.5650,
    name: 'Tama River, Fuchu', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221320006.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-sumida-1', lat: 35.7200, lng: 139.8000,
    name: 'Sumida River, Asakusa', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281010.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-sumida-2', lat: 35.6900, lng: 139.7950,
    name: 'Sumida River, Ryogoku', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281011.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-sumida-3', lat: 35.6600, lng: 139.7850,
    name: 'Sumida River, Tsukiji', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281012.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-nakagawa-1', lat: 35.7600, lng: 139.8500,
    name: 'Naka River, Katsushika Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/221281020.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tsurumi-1', lat: 35.5100, lng: 139.6700,
    name: 'Tsurumi River, Yokohama', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303585001.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-tsurumi-2', lat: 35.5250, lng: 139.6200,
    name: 'Tsurumi River, Midori Ward', city: 'Yokohama', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303585002.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-meguro-1', lat: 35.6400, lng: 139.7100,
    name: 'Meguro River, Meguro Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329001.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-meguro-2', lat: 35.6320, lng: 139.7200,
    name: 'Meguro River, Shinagawa Ward', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329002.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-kanda-1', lat: 35.7000, lng: 139.7600,
    name: 'Kanda River, Chiyoda', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329005.jpg', source: 'MLIT river.go.jp',
  },
  {
    id: 'jp-river-shakujii-1', lat: 35.7400, lng: 139.6700,
    name: 'Shakujii River, Nerima', city: 'Tokyo', country: 'Japan',
    feed_url: 'https://cam.river.go.jp/cam/now/303329010.jpg', source: 'MLIT river.go.jp',
  },
];

export async function fetchJapanCameras(): Promise<CctvCamera[]> {
  return JAPAN_CAMERAS;
}
