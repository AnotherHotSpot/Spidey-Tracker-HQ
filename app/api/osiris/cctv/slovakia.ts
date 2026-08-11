import type { CctvCamera } from './types';

// Both inline Bratislava ids were dead / embedding-disabled. Curated Slovakia
// YouTube cams now live in ./worldcams.ts (verified live + embeddable).
const SLOVAKIA_CAMERAS: CctvCamera[] = [];

export async function fetchSlovakiaCameras(): Promise<CctvCamera[]> {
  return SLOVAKIA_CAMERAS;
}
