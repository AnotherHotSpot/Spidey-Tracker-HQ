// Embedding child process. Runs in its OWN process so transformers.js's native
// onnxruntime-node loads cleanly — in the server process it collides with the
// sherpa-onnx voice worker's already-loaded onnxruntime ("The operating system
// cannot run %1"), because worker threads share one address space. A separate
// process does not. Same fix, same reasons, as voice/kokoro-proc.mjs.
//
// Protocol (parent = backend/os/vault/embedder.js, fork w/ advanced serialization):
//   ← { type: 'ready', dim }               once the model is loaded
//   ← { type: 'error', error }             fatal load failure
//   → { type: 'embed', id, texts }         request (array of strings)
//   ← { type: 'result', id, vectors|error }  Float32Array per text
// Self-terminates when the IPC channel disconnects (parent gone) — no orphans.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MODEL = 'Xenova/all-MiniLM-L6-v2';
const DIM = 384;

process.on('disconnect', () => process.exit(0));

let pipe;
try {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(root, 'data', 'os', 'models', 'hf');
  pipe = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
} catch (e) {
  process.send?.({ type: 'error', error: e.message });
  process.exit(1);
}

process.send({ type: 'ready', dim: DIM });

process.on('message', async (msg) => {
  if (!msg || msg.type !== 'embed') return;
  try {
    const out = await pipe(msg.texts, { pooling: 'mean', normalize: true });
    const vectors = out.tolist().map((v) => Float32Array.from(v));
    process.send({ type: 'result', id: msg.id, vectors });
  } catch (e) {
    process.send({ type: 'result', id: msg.id, error: e.message });
  }
});
