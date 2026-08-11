// False-positive wake gauntlet: proves the wake path does NOT fire on speech
// that merely sounds like the name, and DOES fire on the real thing — using
// the real models, the real config, and the production wake pipeline
// (KWS → wake_verify STT check → idle wake-net), no mic needed.
//
// Born from the 2026-08-08 incident: "ice" is acoustically embedded in
// nice/price/"I see"/ambient media, and the spotter alone answered a hiking
// vlog for an hour. Run this after ANY change to the wake word, thresholds,
// mishearing lists, or verification logic:
//
//   node backend/os/voice/wake-gauntlet.mjs
//
// Two synthesis voices: the configured TTS voice, plus a second (male) voice
// standing in for other people talking in the room. Every phrase is fed as
// 16k PCM through the worker's mic path from the 'idle' state, exactly like
// production. A negative phrase passes when NOTHING wakes — a count-only
// 'wake-rejected' is reported (that's the verification catching a spotter
// hit, i.e. the fix working, not a failure).
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { modelsPresent, modelPaths, MODELS_DIR } from './download-models.mjs';
import { writeKeywordsFile } from './keywords.js';
import { isBareWakeSafe } from './sentences.js';

if (!modelsPresent()) {
  console.error('models missing — run `npm run os:models` first');
  process.exit(1);
}

const cfg = (await import('../config.js')).getOsConfig().voice;
// GAUNTLET_WAKE lets you A/B a candidate wake phrase against the whole corpus
// WITHOUT touching config/os.toml — how "hey ice" was chosen over "ice".
const WAKE = process.env.GAUNTLET_WAKE || cfg.wake_word;
const keywordsFile = path.join(MODELS_DIR, 'keywords-gauntlet.txt');
const { pieces } = writeKeywordsFile({
  phrase: WAKE,
  tokensPath: modelPaths().kws.tokens,
  outPath: keywordsFile,
  threshold: cfg.kws_threshold,
});
console.log(`[gauntlet] wake word "${WAKE}" -> ${pieces.join(' ')}  (kws_threshold ${cfg.kws_threshold}, wake_verify ${cfg.wake_verify !== false})`);

// The detector worker runs the PRODUCTION config: verification on, idle
// wake-net on. Voice B is synth-only (its mic path is never fed).
function bootWorker({ kokoroVoice, detector }) {
  return new Worker(new URL('./worker.js', import.meta.url), {
    workerData: {
      paths: modelPaths(),
      keywordsFile,
      listenWindowMs: cfg.listen_window_ms ?? 8000,
      kwsThreshold: cfg.kws_threshold,
      vadBargeIn: false,
      vadSilenceMs: cfg.vad_silence_ms,
      sttThreads: 2,
      ttsEngine: cfg.tts_engine,
      kokoroVoice,
      kokoroDtype: cfg.kokoro_dtype,
      wakeWord: WAKE,
      wakePrerollMs: cfg.wake_preroll_ms ?? 350,
      wakeSttVerify: detector ? cfg.wake_stt_verify !== false : false,
      wakeVerify: detector ? cfg.wake_verify !== false : false,
    },
  });
}

const det = bootWorker({ kokoroVoice: cfg.kokoro_voice, detector: true });
const OTHER_VOICE = 'am_michael'; // cached male voice — "someone else in the room"
const alt = bootWorker({ kokoroVoice: OTHER_VOICE, detector: false });

function attach(worker, name) {
  const events = [];
  const waiters = [];
  worker.on('message', (m) => { events.push(m); waiters.forEach((w) => w()); });
  worker.on('error', (e) => { console.error(`[${name} worker error]`, e); process.exit(1); });
  const waitForAny = (types, timeoutMs = 60000) =>
    new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const timer = setInterval(() => {
        if (Date.now() > deadline) { clearInterval(timer); reject(new Error(`timeout waiting for ${types.join('|')}`)); }
      }, 100);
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
  return { events, waitForAny };
}
const D = attach(det, 'detector');
const A = attach(alt, 'alt-voice');

function resampleTo16k(f32, fromRate) {
  if (fromRate === 16000) return f32;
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

let synthSeq = 0;
async function synthesize(host, text) {
  const id = `g${synthSeq++}`;
  const worker = host === 'alt' ? alt : det;
  const bus = host === 'alt' ? A : D;
  worker.postMessage({ type: 'synth', id, text });
  for (;;) {
    const r = await bus.waitForAny(['synth-result'], 120000);
    if (r.id !== id) continue; // not ours (shouldn't happen — serial use)
    if (r.error) throw new Error(r.error);
    const i16 = new Int16Array(r.buf);
    const f32 = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
    return resampleTo16k(f32, r.sampleRate);
  }
}

function feed(f32, { frame = 1280 } = {}) {
  for (let i = 0; i < f32.length; i += frame) {
    const slice = f32.subarray(i, Math.min(i + frame, f32.length));
    const i16 = new Int16Array(slice.length);
    for (let j = 0; j < slice.length; j++) i16[j] = Math.max(-1, Math.min(1, slice[j])) * 32767;
    det.postMessage({ type: 'audio', buf: i16.buffer }, [i16.buffer]);
  }
}
const silence = (secs) => new Float32Array(Math.floor(16000 * secs));

// Feed one phrase from idle and watch what the pipeline does with it.
//
// Settling is QUIESCENCE-based, not a fixed sleep: the idle wake-net's STT
// runs on the worker thread and, under load, a verdict can take >2s. An
// earlier fixed 5s window let a slow verdict land inside the NEXT phrase's
// window and score both wrong — every probe here waits until the worker has
// been silent for QUIET_MS before judging. Nothing is synthesized during a
// probe (all clips are rendered up front) so STT never contends with TTS.
const QUIET_MS = 3000;
const PROBE_MAX_MS = 25000;
async function probe(audio) {
  det.postMessage({ type: 'set-idle' });
  await new Promise((r) => setTimeout(r, 250)); // let set-idle land before feeding
  D.events.length = 0;
  feed(silence(1.2)); // streaming KWS wants left context, like a live mic
  feed(audio);
  feed(silence(1.6)); // let the VADs endpoint
  const started = Date.now();
  let lastCount = -1;
  let lastChange = Date.now();
  while (Date.now() - started < PROBE_MAX_MS) {
    await new Promise((r) => setTimeout(r, 100));
    if (D.events.length !== lastCount) { lastCount = D.events.length; lastChange = Date.now(); }
    else if (Date.now() - lastChange > QUIET_MS) break;
  }
  const outcome = { woke: false, rejected: 0, transcript: null };
  for (const m of D.events) {
    if (m.type === 'wake') outcome.woke = true;
    else if (m.type === 'wake-rejected') outcome.rejected++;
    else if (m.type === 'transcript') outcome.transcript = m.text;
  }
  return outcome;
}

// ---- the gauntlet ------------------------------------------------------------
// Negatives: everything the incident log actually fired on, plus the acoustic
// neighbors of "ice". Positives: the real wake, alone and with a command.
const NEGATIVES = [
  'That is a really nice price for the device.',
  'I see what you mean.',
  'Eyes on the road, buddy.',
  'Ace was on TV last night.',
  'The price of rice went up twice.',
  'Nice.',
  'I said we are on our way.',
  'Hey, can you grab that for me?',
  'So anyway, she walks in and says the weather is really nice today.',
  'It is designed for maximum damage and stays inside.', // verbatim from the incident log
  // These two WOKE her in the male voice on 2026-08-08: Parakeet transcribed
  // "Eyes"/"Ace" as literally "Ice", so no mishearing list could stop them —
  // the reason the wake phrase moved to two words. Permanent regression pins.
  'Eyes on the road, buddy, we are late.',
  'Ace of spades was the last card.',
  // "hey"-trap: a two-word wake phrase must not fire on the lead-in alone.
  'Hey, did you see the game last night?',
  'Hey there, nice to meet you.',
  'Hey, I see what you did there.',
  // Acoustic neighbors of "spidey", live since the bare name became a wake in
  // its own right (2026-08-11). "spider"/"speedy" are spotted for RECALL but
  // are ordinary English, so the text verifier accepts them only behind a
  // lead-in — these pin that the bare line did not open a false-wake hole.
  'Spider-Man is on tonight.',
  'The spider in the garage is huge.',
  'Speedy delivery, please.',
  'A spider web stretched across the door.',
  // Third-person narration ABOUT him, from the 2026-08-11 opener vet. These
  // carry the name itself, so the spotter SHOULD fire — the wake must die in
  // verification, because "it/there/now/yeah" are not admitted openers.
  "It's Spidey!",
  "There's Spidey on the screen.",
  'Now Spidey will read the news.',
  'Yeah, Spidey can do that.',
];
// Positives are built from the phrase itself so a two-word wake ("hey ice")
// isn't handed a doubled lead-in ("Hey hey ice"). Recall is checked in BOTH
// voices — the person who actually talks to her is not the TTS voice.
const lead = /^(hey|ok|okay)\b/i.test(WAKE) ? '' : 'Hey ';
const POSITIVES = [
  `${WAKE}.`,
  `${WAKE}, what time is it?`,
  `${lead}${WAKE}, what is the weather like today?`,
  `${WAKE}, add milk to my shopping list.`,
];
// Saying just the NAME has to work too — it is how people actually address him,
// and requiring both words is exactly the bug this harness failed to catch
// after the v1.1.0 rename: the phrase positives above all passed while a plain
// "Spidey?" woke nothing for a whole evening. Only added for a name that is
// safe alone, so a bare-unsafe wake ("hey ice") is not held to a bar it must
// deliberately fail.
const NAME = String(WAKE).trim().split(/\s+/).pop();
if (NAME.toLowerCase() !== String(WAKE).trim().toLowerCase() && isBareWakeSafe(NAME)) {
  POSITIVES.push(
    `${NAME}.`,
    `${NAME}, what time is it?`,
    // Conversational openers (2026-08-11): greetings that end in the name must
    // wake — by the spotter's bare line, or failing that the idle wake-net's
    // opener-prefix match. Both paths run in this harness.
    `What's up ${NAME}?`,
    `Good morning ${NAME}, what is on my calendar?`,
  );
}

try {
  await D.waitForAny(['ready']);
  await A.waitForAny(['ready']);
  console.log('[gauntlet] both pipelines loaded\n');

  // Render EVERY clip before any probing: synthesis on the detector worker
  // would otherwise contend with the idle wake-net's STT and skew verdicts.
  console.log('[gauntlet] rendering clips…');
  const clips = { negA: [], negB: [], pos: [] };
  for (const text of NEGATIVES) clips.negA.push([text, await synthesize('det', text)]);
  for (const text of NEGATIVES) clips.negB.push([text, await synthesize('alt', text)]);
  for (const text of POSITIVES) clips.pos.push([`${cfg.kokoro_voice}: ${text}`, await synthesize('det', text)]);
  for (const text of POSITIVES) clips.pos.push([`${OTHER_VOICE}: ${text}`, await synthesize('alt', text)]);
  console.log('[gauntlet] clips ready\n');

  let failures = 0;
  for (const [voiceName, phrases] of [
    [cfg.kokoro_voice, clips.negA],
    [OTHER_VOICE, clips.negB],
  ]) {
    console.log(`--- negatives, voice ${voiceName} (must stay silent) ---`);
    for (const [text, audio] of phrases) {
      const r = await probe(audio);
      const ok = !r.woke && !r.transcript;
      if (!ok) failures++;
      console.log(
        `${ok ? '  ✅' : '  ❌ WOKE'}  "${text}"` +
        (r.rejected ? `  (kws hit ×${r.rejected}, killed by wake_verify)` : '') +
        (r.transcript ? `  → transcribed as command: "${r.transcript}"` : '') +
        // A wake with no command afterwards is the fingerprint of a pre-roll
        // TAIL wake: the spotter's verdict lagged to the clip's end, and the
        // verify window opened past the words that would have vetoed it.
        (!ok && !r.transcript ? '  (woke with no command — pre-roll tail wake)' : '')
      );
    }
  }

  console.log('--- positives, both voices (must wake) ---');
  for (const [text, audio] of clips.pos) {
    const r = await probe(audio);
    const ok = r.woke;
    if (!ok) failures++;
    console.log(
      `${ok ? '  ✅ woke' : '  ❌ STAYED DEAF'}  "${text}"` +
      (r.transcript ? `  → heard: "${r.transcript}"` : '') +
      (!r.woke && r.rejected ? `  (kws fired but wake_verify rejected ×${r.rejected})` : '')
    );
  }

  console.log(failures === 0 ? '\n[gauntlet] ALL CHECKS PASSED' : `\n[gauntlet] ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
} catch (e) {
  console.error('[gauntlet] ❌', e.message);
  process.exit(1);
}
