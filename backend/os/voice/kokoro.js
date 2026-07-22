// Kokoro TTS engine for the voice worker.
//
// Kokoro-82M (hexgrad, Apache-2.0) via kokoro-js — ONNX, no Python. Higher
// quality than Piper. Default voice bm_george, a British English male (others:
// bm_lewis, bm_daniel, bm_fable). Model: onnx-community/Kokoro-82M-v1.0-ONNX,
// 24 kHz.
//
// WHY A CHILD PROCESS: kokoro-js eagerly loads its native onnxruntime-node at
// import. Inside the sherpa-onnx voice worker that collides with sherpa's own
// onnxruntime already loaded in the same address space ("The operating system
// cannot run %1"). So synthesis runs in a dedicated child process
// (kokoro-proc.mjs) with no sherpa — its native runtime loads cleanly and fast.
// The child exits on IPC disconnect, so it never orphans.
//
// kokoro-js caches the model under its own node_modules; `npm run os:models`
// (downloadKokoro) pre-fetches it.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./kokoro-proc.mjs', import.meta.url));

// Returns { sampleRate, voice, generate(text) -> { samples: Float32Array, sampleRate } }.
export async function createKokoroTts({ voice = 'bm_george', dtype = 'q8' } = {}) {
  const child = fork(CHILD, [], {
    env: { ...process.env, KOKORO_VOICE: voice, KOKORO_DTYPE: dtype },
    serialization: 'advanced', // ships Float32Array PCM efficiently (not JSON)
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  child.unref(); // don't keep the worker alive on the child alone

  const waiters = new Map();
  let seq = 0;
  let sampleRate = 24000;
  let usedVoice = voice;

  const ready = new Promise((resolve, reject) => {
    const onFirst = (m) => {
      if (m?.type === 'ready') { sampleRate = m.sampleRate; usedVoice = m.voice || voice; resolve(); }
      else if (m?.type === 'error') reject(new Error(m.error));
    };
    child.once('message', onFirst);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`kokoro child exited (${code}) before ready`)));
  });

  child.on('message', (m) => {
    if (m?.type !== 'result') return;
    const w = waiters.get(m.id);
    if (!w) return;
    waiters.delete(m.id);
    if (m.error) w.reject(new Error(m.error));
    else w.resolve({ samples: m.samples, sampleRate: m.sampleRate });
  });
  child.on('exit', () => {
    for (const w of waiters.values()) w.reject(new Error('kokoro child exited'));
    waiters.clear();
  });

  await ready;

  return {
    sampleRate,
    voice: usedVoice,
    generate(text) {
      const id = seq++;
      return new Promise((resolve, reject) => {
        waiters.set(id, { resolve, reject });
        try { child.send({ type: 'synth', id, text }); }
        catch (e) { waiters.delete(id); reject(e); }
      });
    },
  };
}
