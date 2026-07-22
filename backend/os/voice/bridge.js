// The Next-safe face of the voice pipeline.
//
// WHY THIS FILE IS SEPARATE FROM index.js (do not merge them back):
//
// index.js spawns the sherpa-onnx pipeline with
//   new Worker(new URL('./worker.js', import.meta.url))
// Next's bundler cannot resolve that — it tries to trace './worker.js' into the
// route bundle and fails the build outright ("Module not found: Can't resolve
// './worker.js'"). So index.js can NEVER be imported, even transitively, from
// anything under app/.
//
// But /api/os/tts and /api/os/health legitimately need to reach the running
// pipeline. This module is what they import: no Worker, no native deps, nothing
// for the bundler to choke on. It reads the live pipeline out of the process-
// wide registry (backend/runtime.js), which index.js populates at startVoice()
// time from server.js's module graph.
//
//   app/api/os/tts/route.js  ──imports──►  bridge.js ──registry──►  index.js
//                                                                   (worker)
import { singleton } from '../../runtime.js';

/** Set by index.js#startVoice: { worker: () => Worker|null, synthesize(text) }. */
export const live = singleton('os.voice.live', () => ({ impl: null }));

/** True when the voice pipeline actually started (enabled AND models loaded). */
export function voiceRunning() {
  return Boolean(live.impl?.worker());
}

/**
 * One-shot TTS for typed turns: text in, { sampleRate, pcm } out (or null when
 * the pipeline is off or synthesis fails). Never touches the voice session.
 */
export function synthesize(text) {
  if (!live.impl) return Promise.resolve(null); // pipeline never started
  return live.impl.synthesize(text);
}

/** 16-bit mono PCM -> a complete WAV file buffer. Pure. */
export function pcmToWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);          // fmt chunk size
  header.writeUInt16LE(1, 20);           // PCM
  header.writeUInt16LE(1, 22);           // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32);           // block align
  header.writeUInt16LE(16, 34);          // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
