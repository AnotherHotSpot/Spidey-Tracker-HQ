// Kokoro TTS child process. Runs in its OWN process so kokoro-js's native
// onnxruntime-node loads cleanly — inside the sherpa-onnx voice worker it
// collides with sherpa's already-loaded onnxruntime ("cannot run %1"), because
// worker threads share one address space. A separate process does not.
//
// Protocol (parent = backend/os/voice/kokoro.js, fork w/ advanced serialization):
//   ← { type: 'ready', sampleRate }        once the model is loaded
//   ← { type: 'error', error }             fatal load failure
//   → { type: 'synth', id, text }          request
//   ← { type: 'result', id, samples|error, sampleRate }   Float32 PCM back
// Self-terminates when the IPC channel disconnects (parent gone) — no orphans.
import { KokoroTTS } from 'kokoro-js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const voice = process.env.KOKORO_VOICE || 'bm_george';
const dtype = process.env.KOKORO_DTYPE || 'q8';

process.on('disconnect', () => process.exit(0));

let tts;
try {
  // Fresh process, no sherpa — the native 'cpu' backend works and is fastest.
  try {
    tts = await KokoroTTS.from_pretrained(MODEL, { dtype, device: 'cpu' });
  } catch {
    tts = await KokoroTTS.from_pretrained(MODEL, { dtype, device: 'wasm' });
  }
} catch (e) {
  process.send?.({ type: 'error', error: e.message });
  process.exit(1);
}

// Validate the voice against what shipped; fall back to a British male.
let useVoice = voice;
try {
  const known = tts.voices ? Object.keys(tts.voices) : [];
  if (known.length && !known.includes(voice)) useVoice = known.includes('bm_george') ? 'bm_george' : known[0];
} catch { /* trust it */ }

process.send({ type: 'ready', sampleRate: 24000, voice: useVoice });

process.on('message', async (msg) => {
  if (!msg || msg.type !== 'synth') return;
  try {
    const audio = await tts.generate(String(msg.text || ''), { voice: useVoice });
    // advanced serialization ships the Float32Array efficiently.
    process.send({ type: 'result', id: msg.id, samples: audio.audio, sampleRate: audio.sampling_rate || 24000 });
  } catch (e) {
    process.send({ type: 'result', id: msg.id, error: e.message });
  }
});
