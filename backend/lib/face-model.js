// The custom Jarvis face model: frontend/public/models/alfred.<ext>, probed by
// the holo renderer at /models/alfred.glb → /models/alfred.obj and served live
// by server.js (no rebuild). Shared by the setup wizard's face-upload route
// and the setup status endpoint.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MODELS_DIR = path.join(root, 'frontend', 'public', 'models');
export const FACE_EXTS = ['.glb', '.gltf', '.obj'];

export const faceVariants = () => FACE_EXTS.map((e) => path.join(MODELS_DIR, `alfred${e}`));

export function faceStatus() {
  const found = faceVariants().find((f) => existsSync(f));
  return { custom: Boolean(found), file: found ? path.basename(found) : null };
}
