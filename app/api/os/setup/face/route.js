// Setup wizard: install a custom Jarvis face model.
//
// POST multipart/form-data with a `model` file (.glb / .gltf / .obj) — saved
// as frontend/public/models/alfred.<ext>, which the holo renderer probes on
// every load of /jarvis (served live by server.js, no rebuild needed). Any
// previous alfred.* is replaced so the probe order can't resurrect an old file.
// DELETE removes the custom model — Jarvis falls back to the built-in sculpt.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODELS_DIR, FACE_EXTS, faceVariants, faceStatus } from '@/backend/lib/face-model';
import { jsonControlPlane, err } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 200 * 1024 * 1024; // sculpted heads are big; malice is bigger

export async function POST(req) {
  let form;
  try {
    form = await req.formData();
  } catch {
    return err('Expected a multipart form upload.');
  }
  const file = form.get('model');
  if (!file || typeof file.arrayBuffer !== 'function') return err('No model file in the upload.');
  const ext = path.extname(String(file.name || '')).toLowerCase();
  if (!FACE_EXTS.includes(ext)) return err('Use a .glb, .gltf, or .obj file.');
  if (file.size > MAX_BYTES) return err('That file is over 200 MB — export a lighter model.');

  const buf = Buffer.from(await file.arrayBuffer());
  if (!buf.length) return err('The uploaded file is empty.');

  mkdirSync(MODELS_DIR, { recursive: true });
  for (const f of faceVariants()) rmSync(f, { force: true }); // one face at a time
  writeFileSync(path.join(MODELS_DIR, `alfred${ext}`), buf);
  return jsonControlPlane({ ok: true, ...faceStatus() });
}

export async function DELETE() {
  for (const f of faceVariants()) rmSync(f, { force: true });
  return jsonControlPlane({ ok: true, ...faceStatus() });
}
