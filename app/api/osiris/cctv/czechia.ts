import type { CctvCamera } from './types';

// Two of three inline Prague ids were dead / login-gated. Curated Czech YouTube
// cams now live in ./worldcams.ts (verified live + embeddable).
const CZECHIA_CAMERAS: CctvCamera[] = [];

export async function fetchCzechiaCameras(): Promise<CctvCamera[]> {
  return CZECHIA_CAMERAS;
}
