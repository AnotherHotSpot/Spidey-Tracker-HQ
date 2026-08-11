import type { CctvCamera } from './types';

// Curated German YouTube live cams now live in ./worldcams.ts (verified live +
// embeddable). This file's old inline pair had a dead/no-embed id, so the
// survivor moved there and this stays empty.
const GERMANY_CAMERAS: CctvCamera[] = [];

export async function fetchGermanyCameras(): Promise<CctvCamera[]> {
  return GERMANY_CAMERAS;
}
