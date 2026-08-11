// Headless voice-pipeline proof: the worker's own TTS synthesizes the wake
// phrase + a question, and we feed that audio back through the mic path.
// Passes when: wake word fires → VAD endpoints → the STT (parakeet) transcribes
// the question → barge-in cuts speech. No mic, no speakers, no network needed.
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
    vadSilenceMs: cfg.vad_silence_ms,
    sttThreads: 2,
    // The TTS config was NOT passed here before, so the test spoke its wake
    // phrase in kokoro's DEFAULT voice at the DEFAULT precision — not the
    // configured one. It was proving the spotter hears a voice HQ never uses.
    ttsEngine: cfg.tts_engine,
    kokoroVoice: cfg.kokoro_voice,
    kokoroDtype: cfg.kokoro_dtype,
    wakeWord: cfg.wake_word,
    wakePrerollMs: cfg.wake_preroll_ms ?? 350,
    wakeSttVerify: false, // loopback proves the KWS path; the idle net has its own unit tests
    wakeVerify: cfg.wake_verify !== false, // ...but the KWS path INCLUDES two-stage verification
  },
});

// A wake phrase that already opens with a lead-in ("hey ice") must not be
// handed another one — "Hey hey ice" is not a wake, by design.
const leadIn = /^(hey|ok|okay)\b/i.test(cfg.wake_word) ? '' : 'Hey ';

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
        // MUST unregister on timeout: a waiter left behind stays subscribed
        // and silently consumes (marks _consumed) the next matching event for
        // an already-rejected promise — which made a retry loop report "no
        // wake" while the worker was demonstrably waking.
        const i = waiters.indexOf(w);
        if (i !== -1) waiters.splice(i, 1);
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
  const utterance = await synthesize(`${leadIn}${cfg.wake_word}, what is my next class today?`);
  console.log(`[loopback] ${(utterance.length / 16000).toFixed(1)}s of audio; feeding the mic path…`);
  worker.postMessage({ type: 'set-idle' });

  // The spotter's verdict is FRAME-PHASE DEPENDENT — the same clip fires or
  // doesn't depending on where the 80ms frame boundaries land relative to
  // speech onset (measured ~85% of alignments at kws_threshold 0.05). A live
  // mic picks that phase at random, so a single-shot assert here is a coin
  // flip; the test retries a few alignments and reports how many fired.
  const ALIGNMENTS = [1.2, 1.0, 1.25, 1.05, 1.15];
  const t0 = Date.now();
  let wake = null;
  let tried = 0;
  for (const lead of ALIGNMENTS) {
    tried++;
    worker.postMessage({ type: 'set-idle' });
    feed(silence(lead)); // streaming KWS wants left-context (a real mic streams continuously)
    feed(utterance);
    feed(silence(1.5));  // trailing silence so the VAD endpoints
    try {
      wake = await waitFor('wake', 6000);
      break;
    } catch { /* this alignment missed — try the next */ }
  }
  if (!wake) {
    console.error(`[loopback] ❌ no wake across ${ALIGNMENTS.length} frame alignments`);
    process.exit(1);
  }
  console.log(`[loopback] ✅ WAKE fired on "${cfg.wake_word}" (+${Date.now() - t0}ms, alignment ${tried}/${ALIGNMENTS.length})`);

  // The wake fires mid-sentence, so the STT captures the tail of the request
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
  const wakeAudio = utterance.subarray(0, Math.floor(16000 * 1.8)); // the wake phrase at the head of the clip
  const t1 = Date.now();
  // Barge-in rides the SPOTTER — the idle wake-net does not run while she is
  // speaking — so it inherits the same frame-phase dependence as stage 1.
  let stop = null;
  for (const lead of [0.6, 0.65, 0.7, 0.75, 0.8]) {
    feed(silence(lead));
    feed(wakeAudio);
    feed(silence(0.5)); // trailing context so the streaming KWS flushes the name
    try { stop = await waitFor('stop-audio', 6000); break; } catch { /* try next alignment */ }
  }
  if (!stop) {
    console.error('[loopback] ❌ barge-in never cut the speech across 5 alignments');
    process.exit(1);
  }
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
