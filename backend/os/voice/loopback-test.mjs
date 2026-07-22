// Headless voice-pipeline proof: the worker's own TTS synthesizes the wake
// phrase + a question, and we feed that audio back through the mic path.
// Passes when: wake word fires → VAD endpoints → whisper transcribes the
// question → barge-in cuts speech. No mic, no speakers, no network needed.
//
//   node backend/os/voice/loopback-test.mjs
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { modelsPresent, modelPaths, MODELS_DIR } from './download-models.mjs';
import { writeKeywordsFile } from './keywords.js';

if (!modelsPresent()) {
  console.error('models missing — run `npm run os:models` first');
  process.exit(1);
}

// Use the configured wake word + threshold so the test tracks real config
// (the single-word "jarvis" wants a lower threshold than "hey jarvis" did).
const cfg = (await import('../config.js')).getOsConfig().voice;
const keywordsFile = path.join(MODELS_DIR, 'keywords-hq.txt');
const { pieces, line } = writeKeywordsFile({
  phrase: cfg.wake_word,
  tokensPath: modelPaths().kws.tokens,
  outPath: keywordsFile,
  threshold: cfg.kws_threshold,
});
console.log(`[loopback] wake word pieces: ${pieces.join(' ')}   (${line})`);

const worker = new Worker(new URL('./worker.js', import.meta.url), {
  workerData: {
    paths: modelPaths(),
    keywordsFile,
    listenWindowMs: 8000,
    kwsThreshold: cfg.kws_threshold,
    vadBargeIn: false,
    sttThreads: 2,
  },
});

const events = [];
const waiters = [];
worker.on('message', (m) => {
  if (m.type !== 'audio') console.log('[worker]', JSON.stringify({ ...m, buf: undefined }));
  events.push(m);
  waiters.forEach((w) => w());
});
worker.on('error', (e) => { console.error('[worker error]', e); process.exit(1); });

// One waiter per call, matching any of `types` in arrival order — a lost
// Promise.race here would keep consuming events invisibly, so no racing.
function waitForAny(types, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (Date.now() > deadline) {
        clearInterval(timer);
        reject(new Error(`timeout waiting for ${types.join('|')}`));
      }
    }, 250);
    const check = () => {
      const hit = events.find((e) => types.includes(e.type) && !e._consumed);
      if (!hit) return false;
      hit._consumed = true;
      clearInterval(timer);
      resolve(hit);
      return true;
    };
    if (check()) return;
    const w = () => { if (check()) waiters.splice(waiters.indexOf(w), 1); };
    waiters.push(w);
  });
}
const waitFor = (type, timeoutMs) => waitForAny([type], timeoutMs);

// naive linear resampler (22050 -> 16000) — test-only
function resampleTo16k(f32, fromRate) {
  const ratio = fromRate / 16000;
  const out = new Float32Array(Math.floor(f32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    out[i] = f32[i0] * (1 - frac) + (f32[Math.min(i0 + 1, f32.length - 1)] || 0) * frac;
  }
  return out;
}

async function synthesize(text) {
  const chunks = [];
  worker.postMessage({ type: 'speak', id: 'synth', text });
  worker.postMessage({ type: 'speak-end' });
  let sampleRate = 22050;
  for (;;) {
    const next = await waitForAny(['audio', 'audio-end']);
    if (next.type === 'audio-end') break;
    sampleRate = next.sampleRate;
    chunks.push(new Int16Array(next.buf));
  }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const f32 = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { for (let i = 0; i < c.length; i++) f32[off++] = c[i] / 32768; }
  return resampleTo16k(f32, sampleRate);
}

function feed(f32, { frame = 1280 } = {}) {
  for (let i = 0; i < f32.length; i += frame) {
    const slice = f32.subarray(i, Math.min(i + frame, f32.length));
    const i16 = new Int16Array(slice.length);
    for (let j = 0; j < slice.length; j++) i16[j] = Math.max(-1, Math.min(1, slice[j])) * 32767;
    worker.postMessage({ type: 'audio', buf: i16.buffer }, [i16.buffer]);
  }
}

const silence = (secs) => new Float32Array(Math.floor(16000 * secs));

try {
  await waitFor('ready');
  console.log('[loopback] pipeline loaded');

  // --- 1. wake + question, spoken by the pipeline's own voice --------------
  // The wake keyword is the bare name "jarvis". Synthesized in ISOLATION
  // ("Jarvis.") Piper gives it a weak onset the small KWS model misses, so the
  // test speaks it inside a natural flowing sentence — the same "jarvis" the
  // keyword matches, which the KWS reliably fires on (+~100ms). A real human
  // voice articulates the bare name fully; if the real-mic wake is too eager
  // or too deaf, tune [voice] kws_threshold. See RUNBOOK.
  console.log('[loopback] synthesizing test utterance…');
  const utterance = await synthesize('Hey Jarvis, what is my next class today?');
  console.log(`[loopback] ${(utterance.length / 16000).toFixed(1)}s of audio; feeding the mic path…`);
  worker.postMessage({ type: 'set-idle' });

  const t0 = Date.now();
  feed(silence(1.2)); // streaming KWS wants left-context (a real mic streams continuously)
  feed(utterance);
  feed(silence(1.5)); // trailing silence so the VAD endpoints

  const wake = await waitFor('wake', 30000);
  console.log(`[loopback] ✅ WAKE fired on "jarvis" (+${Date.now() - t0}ms)`);

  // The wake fires mid-sentence, so whisper captures the tail of the request
  // (a real pause after the name avoids this). We assert the pipeline heard
  // real words, not the exact phrase.
  const tr = await waitFor('transcript', 60000);
  console.log(`[loopback] ✅ TRANSCRIPT: "${tr.text}" (stt ${tr.stt_ms}ms for ${tr.audio_secs}s audio)`);
  if (!/class|today/i.test(tr.text)) {
    console.error('[loopback] ❌ transcript did not contain "class" or "today"');
    process.exit(1);
  }

  // --- 2. barge-in: wake word while speaking cuts the audio ----------------
  console.log('[loopback] testing barge-in…');
  events.forEach((e) => { e._consumed = true; }); // stale events must not satisfy stage 2
  worker.postMessage({
    type: 'speak', id: 'long',
    text: 'This is a rather long sentence that should be interrupted the moment you call my name again, sir.',
  });
  await waitFor('audio', 30000); // synthesis under way / queued to client
  const wakeAudio = utterance.subarray(0, Math.floor(16000 * 1.4)); // the "Hey Jarvis" lead-in
  const t1 = Date.now();
  feed(silence(0.6));
  feed(wakeAudio);
  const stop = await waitFor('stop-audio', 20000);
  if (stop.reason !== 'barge-in') {
    console.error(`[loopback] ❌ expected stop-audio reason "barge-in", got "${stop.reason}"`);
    process.exit(1);
  }
  await waitFor('wake', 5000);
  console.log(`[loopback] ✅ BARGE-IN: speech cut (${stop.reason}) +${Date.now() - t1}ms after wake audio`);

  console.log('\n[loopback] ALL CHECKS PASSED');
  process.exit(0);
} catch (e) {
  console.error('[loopback] ❌', e.message);
  process.exit(1);
}
