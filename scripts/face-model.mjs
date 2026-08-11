// `npm run os:face-model` — stage everything the lock screen's face model needs
// into frontend/public/models/face/, so the lock works with the network off.
//
// Two kinds of asset, both copied/downloaded ONCE at setup time. The lock screen
// itself never touches the network: MediaPipe defaults to loading its WASM from
// a jsDelivr CDN, which would make a local, offline-first app fail to unlock on
// a plane. Everything is served from HQ's own /models/ route instead.
//
//   • the WASM runtime  — copied out of node_modules/@mediapipe/tasks-vision
//   • face_landmarker.task — downloaded from Google's model storage
//
// Idempotent: present files are skipped. Safe to re-run after an npm install
// bumps the package (the WASM must match the JS it ships with, so a version
// bump means re-running this).
import { createWriteStream, existsSync, mkdirSync, copyFileSync, readdirSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'frontend', 'public', 'models', 'face');
const WASM_SRC = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');

const TASK_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

async function download(url, dest) {
  if (existsSync(dest) && statSync(dest).size > 0) {
    console.log(`  skip (present)  ${path.basename(dest)}`);
    return;
  }
  process.stdout.write(`  downloading     ${path.basename(dest)} … `);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  console.log(`${(statSync(dest).size / 1e6).toFixed(1)} MB`);
}

mkdirSync(path.join(OUT, 'wasm'), { recursive: true });

if (!existsSync(WASM_SRC)) {
  console.error('  @mediapipe/tasks-vision is not installed — run `npm install` first.');
  process.exit(1);
}
for (const f of readdirSync(WASM_SRC)) {
  const dest = path.join(OUT, 'wasm', f);
  copyFileSync(path.join(WASM_SRC, f), dest);
}
console.log(`  copied          ${readdirSync(WASM_SRC).length} MediaPipe WASM files`);

await download(TASK_URL, path.join(OUT, 'face_landmarker.task'));

console.log('\n  Face model ready. Enroll in Settings → Lock to turn the lock screen on.\n');
