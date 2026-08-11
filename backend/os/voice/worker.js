// The HQ/OS voice pipeline, in its own worker thread so model inference never
// blocks the Express event loop. Owns all four local models:
//
//   wake word (zipformer KWS) → VAD (silero) → STT (parakeet) → TTS (kokoro/piper)
//
// State machine: idle → (wake) → listening → (utterance) → thinking →
// (speak) → speaking → idle. The kernel runs on the main thread; this worker
// only turns audio into transcripts and text into audio.
//
// Privacy: audio lives in memory only — nothing here ever writes samples to
// disk. Barge-in: the wake word keeps being scored while speaking; a hit
// clears the speech queue instantly (optionally plain speech does too).
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { audioRoute, matchWakePrefix, containsWakePhrase } from './sentences.js';

const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');

const {
  paths,            // from download-models.mjs modelPaths()
  keywordsFile,     // written by keywords.js for the configured wake phrase
  listenWindowMs,   // max wait for speech to start after wake
  kwsThreshold,
  vadBargeIn,       // also barge in on plain speech (needs good echo cancel)
  vadSilenceMs,     // trailing silence (ms) that ends an utterance (config: voice.vad_silence_ms)
  sttThreads,
  ttsSpeaker,       // speaker id for multi-speaker Piper voices (vctk etc.)
  ttsEngine,        // 'kokoro' (default) or 'piper'
  kokoroVoice,      // e.g. bm_george (British male)
  kokoroDtype,      // q8 | fp32 | ...
  wakeWord,         // wake phrase TEXT, for the idle wake-net's transcript match
  wakePrerollMs,    // audio replayed into the VAD on wake so onsets aren't clipped
  wakeSttVerify,    // idle wake-net: transcribe idle speech in memory to catch KWS misses
  wakeVerify,       // two-stage wake: a KWS hit must be confirmed by an STT pass over the pre-roll
} = workerData;
const SID = ttsSpeaker ?? 0;
const ENGINE = ttsEngine === 'piper' ? 'piper' : 'kokoro';

const SR = 16000;

const post = (msg, transfer) => parentPort.postMessage(msg, transfer);

// ---- models -----------------------------------------------------------------

const spotter = new sherpa.KeywordSpotter({
  featConfig: { sampleRate: SR, featureDim: 80 },
  modelConfig: {
    transducer: {
      encoder: paths.kws.encoder,
      decoder: paths.kws.decoder,
      joiner: paths.kws.joiner,
    },
    tokens: paths.kws.tokens,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  },
  keywordsFile,
  keywordsScore: 2.0,
  keywordsThreshold: kwsThreshold,
  maxActivePaths: 4,
});
let kwsStream = spotter.createStream();

const vad = new sherpa.Vad(
  {
    sileroVad: {
      model: paths.vad,
      threshold: 0.5,
      minSilenceDuration: (vadSilenceMs ?? 700) / 1000,  // endpoint on trailing silence (config: voice.vad_silence_ms)
      minSpeechDuration: 0.25,
      maxSpeechDuration: 30,    // spec: hard 30s ceiling
      windowSize: 512,
    },
    sampleRate: SR,
    numThreads: 1,
    debug: 0,
  },
  120 // seconds of internal buffer
);

// The idle wake-net's own VAD (config: voice.wake_stt_verify). A second,
// independent detector for the wake word: while HQ is idle/thinking, speech
// segments are transcribed IN MEMORY and checked for a leading "Spidey" — the
// backstop for keyword-spotter misses. Snappier endpointing than the main VAD
// (a wake check shouldn't wait out long trailing silence) and a short ceiling
// (ambient conversation is not worth transcribing).
const IDLE_NET_MAX_SECS = 6;
const vadIdle = wakeSttVerify
  ? new sherpa.Vad(
      {
        sileroVad: {
          model: paths.vad,
          threshold: 0.5,
          minSilenceDuration: 0.45,
          minSpeechDuration: 0.25,
          maxSpeechDuration: IDLE_NET_MAX_SECS,
          windowSize: 512,
        },
        sampleRate: SR,
        numThreads: 1,
        debug: 0,
      },
      60
    )
  : null;

const stt = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: SR, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: paths.stt.encoder, decoder: paths.stt.decoder, joiner: paths.stt.joiner },
    tokens: paths.stt.tokens,
    modelType: 'nemo_transducer',
    numThreads: sttThreads,
    provider: 'cpu',
    debug: 0,
  },
});

// ---- TTS engine (kokoro | piper) --------------------------------------------
// synth(text) => Promise<{ samples: Float32Array, sampleRate }>. Loaded async —
// Kokoro initialises an ONNX model — but wake/VAD/STT above are already live, so
// the wake word works even before TTS finishes loading. `ready` fires after it.
let ttsSampleRate = SR;
let synth = null;

const ttsReady = (async () => {
  if (ENGINE === 'kokoro') {
    const { createKokoroTts } = await import('./kokoro.js');
    const k = await createKokoroTts({ voice: kokoroVoice, dtype: kokoroDtype });
    ttsSampleRate = k.sampleRate;
    synth = (text) => k.generate(text);
  } else {
    const piper = new sherpa.OfflineTts({
      model: {
        vits: { model: paths.tts.model, tokens: paths.tts.tokens, dataDir: paths.tts.dataDir },
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
      maxNumSentences: 1,
    });
    ttsSampleRate = piper.sampleRate;
    synth = async (text) => {
      const a = piper.generate({ text, sid: SID, speed: 1.0 });
      return { samples: a.samples, sampleRate: a.sampleRate };
    };
  }
})();

ttsReady.then(
  () => post({ type: 'ready', ttsSampleRate, ttsEngine: ENGINE }),
  (e) => post({ type: 'error', error: `tts-init: ${e.message}` }),
);

// Float32 [-1,1] -> Int16 PCM for the wire.
function f32ToI16(samples) {
  const i16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    i16[i] = v < 0 ? v * 32768 : v * 32767;
  }
  return i16;
}

// ---- state ------------------------------------------------------------------

let state = 'idle';
let sawSpeech = false;
let speechStartedAt = 0;  // epoch ms the VAD first heard speech — the latency clock's zero
let lastVoiceAt = 0;      // epoch ms the VAD last reported in-speech (deadlock watchdog)
let listenOpenedAt = 0;   // epoch ms the mic window opened (wake / relisten)
let listenDeadline = 0;
let speechGen = 0;        // bumped on barge-in/kill: stale speak items drop
let wakeSeq = 0;          // bumped on every wake; echoed back on 'speak' to drop in-flight stragglers
let speakQueue = [];      // [{ gen, id, text }]
let speakEndPending = false;
let synthesizing = false;

function setState(s) {
  if (state === s) return;
  state = s;
  // Leaving the idle net's domain (listening/speaking own the audio now):
  // reset its VAD so a half-heard pre-wake segment can't resume across the gap.
  if (vadIdle && (s === 'listening' || s === 'speaking')) { vadIdle.reset(); vadIdle.clear(); }
  post({ type: 'state', state: s });
}

// ---- pre-roll ----------------------------------------------------------------
// A short rolling buffer of the most recent mic audio. The keyword spotter's
// verdict lands a beat AFTER the name ends, so in "Spidey what's the time" the
// first words of the command are already flowing before the wake fires — they
// used to be routed to the spotter only and LOST, which is how "enter content
// mode protocol" was transcribed as "by the enter into content mode protocol".
// On wake, the tail of this buffer is replayed into the VAD so the capture
// starts from just before the wake verdict. (The replay usually includes the
// name's tail; the orchestrator strips a leading wake word from transcripts.)
const PREROLL_CAP_SAMPLES = Math.round(1.2 * SR);
const preRoll = [];
let preRollSamples = 0;

function pushPreRoll(f32) {
  preRoll.push(f32);
  preRollSamples += f32.length;
  while (preRoll.length > 1 && preRollSamples - preRoll[0].length >= PREROLL_CAP_SAMPLES) {
    preRollSamples -= preRoll.shift().length;
  }
}

function int16ToFloat32(buf) {
  const i16 = new Int16Array(buf);
  const f32 = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
  return f32;
}

// ---- wake word ---------------------------------------------------------------

function feedKws(f32) {
  kwsStream.acceptWaveform({ samples: f32, sampleRate: SR });
  while (spotter.isReady(kwsStream)) spotter.decode(kwsStream);
  const r = spotter.getResult(kwsStream);
  if (r && r.keyword) {
    spotter.reset(kwsStream);
    return true;
  }
  return false;
}

// ---- two-stage wake verification (config: voice.wake_verify) -----------------
// The keyword spotter is ACOUSTIC only: "ice" encodes as ▁I CE, a sound that is
// embedded in nice / price / advice / "I see" / any TV audio — and the
// 2026-08-08 event log shows exactly that: hours of ambient media waking her
// and being answered. So a KWS hit alone no longer opens the mic. The pre-roll
// buffer (which contains the audio the spotter just fired on) is transcribed
// in memory and must CONTAIN the wake phrase as adjacent words (LOOSE
// mishearing tier — two independent models agreeing is a real wake).
//
// CONTAINS, not starts-with: the pre-roll is a rolling window ending at the
// spotter's verdict, so in a real room it usually opens mid-noise or mid-word.
// Requiring the phrase to lead it rejected genuine wakes live (2026-08-09:
// three rejections in the 36s before a wake that worked). Ambient speech still
// cannot pass — it does not contain "hey ice" as a word sequence.
//
// Same privacy contract as the idle wake-net: the transcript exists only for
// this comparison; a rejection posts a count-only event, never the text.
function verifiedKwsWake() {
  if (!wakeVerify) return true;
  let len = 0;
  for (const f of preRoll) len += f.length;
  if (!len) return false;
  const buf = new Float32Array(len);
  let off = 0;
  for (const f of preRoll) { buf.set(f, off); off += f.length; }
  const stream = stt.createStream();
  stream.acceptWaveform({ samples: buf, sampleRate: SR });
  stt.decode(stream);
  const text = (stt.getResult(stream).text || '').trim();
  return containsWakePhrase(text, wakeWord || 'ice', { loose: true });
}

function onWake({ preroll = true, extraPrerollMs = 0 } = {}) {
  stopSpeech('barge-in');
  wakeSeq++;
  vad.reset();
  vad.clear();
  sawSpeech = false;
  speechStartedAt = 0;
  lastVoiceAt = 0;
  // KWS wake: replay the last few hundred ms so words spoken between the end
  // of the name and the spotter's verdict make it into the utterance. Manual
  // wake (emblem click) skips this — the user clicks FIRST, then speaks, and
  // replaying pre-click room audio would capture speech they never aimed at HQ.
  // extraPrerollMs widens the replay by however long wake VERIFICATION took,
  // so words spoken during the ~100ms STT check aren't lost either.
  if (preroll && (wakePrerollMs ?? 0) > 0) {
    const want = Math.round(((wakePrerollMs + extraPrerollMs) / 1000) * SR);
    let have = 0;
    const tail = [];
    for (let i = preRoll.length - 1; i >= 0 && have < want; i--) {
      tail.unshift(preRoll[i]);
      have += preRoll[i].length;
    }
    for (const f of tail) vad.acceptWaveform(f);
  }
  listenOpenedAt = Date.now();
  listenDeadline = listenOpenedAt + listenWindowMs;
  setState('listening');
  post({ type: 'wake', seq: wakeSeq });
}

// ---- listening / STT ----------------------------------------------------------

function feedVad(f32) {
  vad.acceptWaveform(f32);
  const detected = vad.isDetected();
  if (detected) lastVoiceAt = Date.now();
  if (!sawSpeech && detected) {
    sawSpeech = true;
    speechStartedAt = Date.now();
    post({ type: 'speech-start' });
  }
  // Concatenate every completed segment — a mid-sentence breath can split one
  // utterance into two segments, and keeping only the latest dropped the first
  // half of what the user said.
  const segs = [];
  let segLen = 0;
  while (!vad.isEmpty()) {
    const seg = vad.front();
    vad.pop();
    segs.push(seg.samples);
    segLen += seg.samples.length;
  }
  let utterance = null;
  if (segs.length === 1) utterance = segs[0];
  else if (segs.length > 1) {
    utterance = new Float32Array(segLen);
    let off = 0;
    for (const s of segs) { utterance.set(s, off); off += s.length; }
  }
  if (utterance) {
    // The VAD has just declared the utterance over. That verdict costs
    // minSilenceDuration (voice.vad_silence_ms) of real time on every single
    // turn, so `endpoint_at` is reported separately from the STT decode below —
    // conflating them hides a fixed, config-tunable delay inside "STT is slow".
    const endpointAt = Date.now();
    setState('thinking');
    const secs = utterance.length / SR;
    const started = Date.now();
    const stream = stt.createStream();
    stream.acceptWaveform({ samples: utterance, sampleRate: SR });
    stt.decode(stream);
    const text = (stt.getResult(stream).text || '').trim();
    const sttMs = Date.now() - started;
    post({
      type: 'transcript', text, audio_secs: Math.round(secs * 10) / 10, stt_ms: sttMs,
      timings: {
        listen_opened_at: listenOpenedAt || null,
        // Speech-start is the trace's t0. If the VAD never raised it (a segment
        // that arrived in one shot), derive it from the segment's own length.
        speech_started_at: speechStartedAt || Math.round(endpointAt - secs * 1000),
        endpoint_at: endpointAt,
        stt_ms: sttMs,
        audio_secs: Math.round(secs * 100) / 100,
        segments: segs.length,
        vad_silence_ms: vadSilenceMs ?? 700,
      },
    });
    return;
  }
  if (!sawSpeech && Date.now() > listenDeadline) {
    setState('idle');
    post({ type: 'listen-timeout' });
    return;
  }
  // Deadlock watchdog. The deadline check above is gated on !sawSpeech, so a
  // VAD blip that flagged speech but was too short to ever become a segment
  // (< minSpeechDuration) used to pin the window open FOREVER: no timeout, no
  // transcript — and (pre-overhaul) no wake word either, since the spotter was
  // not scored in 'listening'. That is the "mic armed but he never hears me"
  // failure in the event log. Real speech always yields a segment within
  // vad_silence_ms of going quiet, so well past that with nothing queued means
  // the blip was noise: re-arm the deadline path.
  if (
    sawSpeech && !detected && vad.isEmpty() && lastVoiceAt &&
    Date.now() - lastVoiceAt > (vadSilenceMs ?? 700) + 1500
  ) {
    sawSpeech = false;
    speechStartedAt = 0;
  }
}

// ---- idle wake-net (config: voice.wake_stt_verify) ---------------------------
// The keyword spotter is fast but can miss — a 3.3M acoustic model scoring a
// short made-up name. This net catches what it drops: while HQ is idle or
// thinking, VAD-detected speech is transcribed and checked for a LEADING wake
// word. Privacy contract (see audioRoute's doc in sentences.js): the transcript
// exists in worker memory for exactly this comparison — an unmatched one is
// discarded right here, never posted, logged, spoken about, or answered. Only
// an utterance that begins with his name has any effect.
//
// A match that carries a command ("Spidey what's the weather") dispatches the
// WHOLE utterance directly — Handy-style full-clip capture, no second listen
// window, nothing to repeat. A bare name opens the normal listen window.
function feedIdleNet(f32) {
  vadIdle.acceptWaveform(f32);
  const segs = [];
  let segLen = 0;
  while (!vadIdle.isEmpty()) {
    const seg = vadIdle.front();
    vadIdle.pop();
    segs.push(seg.samples);
    segLen += seg.samples.length;
  }
  if (!segs.length) return;
  let utterance;
  if (segs.length === 1) utterance = segs[0];
  else {
    utterance = new Float32Array(segLen);
    let off = 0;
    for (const s of segs) { utterance.set(s, off); off += s.length; }
  }
  const secs = utterance.length / SR;
  if (secs < 0.3 || secs > IDLE_NET_MAX_SECS + 0.5) return; // blip / ambient rambling
  const endpointAt = Date.now();
  const started = endpointAt;
  const stream = stt.createStream();
  stream.acceptWaveform({ samples: utterance, sampleRate: SR });
  stt.decode(stream);
  const text = (stt.getResult(stream).text || '').trim();
  const sttMs = Date.now() - started;
  const m = matchWakePrefix(text, wakeWord || 'ice');
  if (!m.matched) return; // not addressed to HQ — discarded, end of story
  stopSpeech('barge-in');
  wakeSeq++;
  post({ type: 'wake', seq: wakeSeq });
  const restWords = m.rest.replace(/[^\w\s']/g, ' ').split(/\s+/).filter(Boolean);
  if (restWords.length >= 2) {
    setState('thinking');
    post({
      type: 'transcript', text: m.rest, audio_secs: Math.round(secs * 10) / 10, stt_ms: sttMs,
      timings: {
        listen_opened_at: null,
        speech_started_at: Math.round(endpointAt - secs * 1000),
        endpoint_at: endpointAt,
        stt_ms: sttMs,
        audio_secs: Math.round(secs * 100) / 100,
        segments: segs.length,
        vad_silence_ms: 450, // the idle net's own endpointing, not voice.vad_silence_ms
        wake_net: true,
      },
    });
  } else {
    // Just the name: open the normal listen window for the command.
    vad.reset(); vad.clear();
    sawSpeech = false;
    speechStartedAt = 0;
    lastVoiceAt = 0;
    listenOpenedAt = Date.now();
    listenDeadline = listenOpenedAt + listenWindowMs;
    setState('listening');
  }
}

// ---- speaking / TTS ------------------------------------------------------------

// Synthesis cache: exact text -> PCM. Stock lines ("Standing by, sir.",
// confirmation prompts) and repeated replies come back in ~0ms instead of
// ~1-3s of Kokoro synth. LRU, small, and RAM-only. Entries store their own
// Int16Array; a COPY is posted each time because postMessage transfers detach
// the buffer they carry.
const ttsCache = new Map(); // text -> { sampleRate, i16 }
const TTS_CACHE_MAX = 48;
const TTS_CACHE_MAX_CHARS = 300;

function ttsCacheGet(text) {
  const e = ttsCache.get(text);
  if (e) { ttsCache.delete(text); ttsCache.set(text, e); } // refresh LRU order
  return e || null;
}

function ttsCachePut(text, sampleRate, i16) {
  if (!text || text.length > TTS_CACHE_MAX_CHARS) return;
  if (ttsCache.has(text)) ttsCache.delete(text);
  ttsCache.set(text, { sampleRate, i16 });
  while (ttsCache.size > TTS_CACHE_MAX) ttsCache.delete(ttsCache.keys().next().value);
}

// Synthesize (or fetch cached) one text; returns { sampleRate, i16 } where i16
// is SAFE TO TRANSFER (always a fresh copy of the cached array).
async function synthPcm(text) {
  const hit = ttsCacheGet(text);
  if (hit) return { sampleRate: hit.sampleRate, i16: hit.i16.slice(), cached: true };
  await ttsReady;
  const audio = await synth(text);
  const i16 = f32ToI16(audio.samples);
  ttsCachePut(text, audio.sampleRate, i16);
  return { sampleRate: audio.sampleRate, i16: i16.slice(), cached: false };
}

// Warm the cache with the orchestrator's stock lines as soon as TTS is up, so
// the first "Standing by, sir." of the day is instant too. Serial and lazy —
// never blocks live synthesis (pumpSpeech awaits the same ttsReady).
async function precache(texts) {
  for (const text of texts || []) {
    if (!text || ttsCache.has(text)) continue;
    try {
      await ttsReady;
      const audio = await synth(text);
      ttsCachePut(text, audio.sampleRate, f32ToI16(audio.samples));
    } catch { /* precache is best-effort */ }
    await new Promise((r) => setImmediate(r));
  }
}

function stopSpeech(reason) {
  speechGen++;
  speakQueue = [];
  speakEndPending = false;
  post({ type: 'stop-audio', reason });
}

async function pumpSpeech() {
  if (synthesizing) return;
  synthesizing = true;
  while (speakQueue.length) {
    const item = speakQueue.shift();
    if (item.gen !== speechGen) continue;
    setState('speaking');
    let audio;
    // Synthesis is serialized, so a sentence can wait behind the previous one
    // (queued_ms) before its own synthesis (synth_ms) even begins. Both are
    // reported: only the FIRST sentence's pair is on the critical path to the
    // user hearing anything, and telling them apart is the difference between
    // "Kokoro is slow" and "we queued too much before speaking".
    const startedAt = Date.now();
    let pcm;
    try {
      pcm = await synthPcm(item.text);
    } catch (e) {
      post({ type: 'error', error: `tts: ${e.message}` });
      continue;
    }
    if (item.gen !== speechGen) continue; // barged in mid-synthesis
    post(
      {
        type: 'audio', id: item.id, sampleRate: pcm.sampleRate, buf: pcm.i16.buffer,
        timings: {
          queued_ms: startedAt - item.queuedAt,
          synth_ms: Date.now() - startedAt,
          chars: item.text.length,
          audio_ms: Math.round((pcm.i16.length / pcm.sampleRate) * 1000),
          cached: pcm.cached,
        },
      },
      [pcm.i16.buffer]
    );
    // Yield so queued mic frames (barge-in detection) get processed.
    await new Promise((r) => setImmediate(r));
  }
  synthesizing = false;
  if (speakEndPending) {
    speakEndPending = false;
    post({ type: 'audio-end' });
  }
}

// One-shot synthesis for HTTP callers (typed turns / POST /api/os/tts). Bypasses
// the speak queue and the state machine entirely — the result routes back by id.
async function handleSynth(msg) {
  const startedAt = Date.now();
  try {
    const pcm = await synthPcm(msg.text);
    post({
      type: 'synth-result', id: msg.id, sampleRate: pcm.sampleRate, buf: pcm.i16.buffer,
      timings: {
        synth_ms: Date.now() - startedAt,
        chars: msg.text.length,
        audio_ms: Math.round((pcm.i16.length / pcm.sampleRate) * 1000),
        cached: pcm.cached,
      },
    }, [pcm.i16.buffer]);
  } catch (e) {
    post({ type: 'synth-result', id: msg.id, error: `tts: ${e.message}` });
  }
}

// ---- message loop ---------------------------------------------------------------

parentPort.on('message', (msg) => {
  if (msg.type === 'audio') {
    const f32 = int16ToFloat32(msg.buf);
    pushPreRoll(f32);
    // The wake word is scored in EVERY state — including 'listening', where a
    // hit restarts the capture (his name always opens a fresh mic; see
    // audioRoute's doc). audioRoute stays the single gate for what the frame
    // may become; the idle wake-net below is the transcript-side backstop for
    // spotter misses, active only where audio is otherwise ignored.
    const wakeDetected = feedKws(f32);
    const route = audioRoute(state, { wakeDetected, vadBargeIn });
    switch (route) {
      case 'transcribe':
        feedVad(f32);
        break;
      case 'wake': {
        // Two-stage wake: the acoustic hit must survive the STT prefix check
        // (verifiedKwsWake above) before the mic opens. The check costs
        // ~100-200ms; the elapsed time is added to the pre-roll replay so
        // nothing said during it is clipped. A manual (emblem) wake never
        // passes through here and is never verified.
        const t0 = Date.now();
        if (verifiedKwsWake()) onWake({ extraPrerollMs: Date.now() - t0 });
        else post({ type: 'wake-rejected', detector: 'kws' });
        break;
      }
      case 'barge-check':
        vad.acceptWaveform(f32);
        if (vad.isDetected()) { vad.reset(); vad.clear(); onWake(); }
        break;
      // 'ignore': never becomes agent input — but idle/thinking frames still
      // pass the wake-net, which transcribes solely to spot a missed wake.
    }
    if (route === 'ignore' && vadIdle && (state === 'idle' || state === 'thinking')) {
      feedIdleNet(f32);
    }
    return;
  }
  switch (msg.type) {
    case 'speak':
      // Interrupt hardening: a wake clears the speak queue (stopSpeech), but a
      // sentence the main thread posted BEFORE it processed the 'wake' message
      // is still in flight — it would arrive here with a fresh gen and
      // resurrect the voice mid-listen. msg.wake is the orchestrator's
      // last-seen wake seq; a mismatch means the sentence belongs to the
      // interrupted turn, so it is dropped.
      if (msg.wake !== undefined && msg.wake !== wakeSeq) break;
      speakQueue.push({ gen: speechGen, id: msg.id, text: msg.text, queuedAt: Date.now() });
      pumpSpeech();
      break;
    case 'synth':
      handleSynth(msg); // async; result routes back by id
      break;
    case 'speak-end': // all sentences queued; fire audio-end when synth drains
      if (msg.wake !== undefined && msg.wake !== wakeSeq) break; // stale turn's tail
      speakEndPending = true;
      if (!synthesizing && !speakQueue.length) {
        speakEndPending = false;
        post({ type: 'audio-end' });
      }
      break;
    case 'listen': // (re)enter listening, e.g. for a voice confirmation
      vad.reset(); vad.clear();
      sawSpeech = false;
      speechStartedAt = 0;
      lastVoiceAt = 0;
      listenOpenedAt = Date.now();
      listenDeadline = listenOpenedAt + (msg.windowMs || listenWindowMs);
      setState('listening');
      break;
    case 'manual-wake':
      // The spider-emblem button: like a KWS hit — cuts speech, opens the mic,
      // and posts 'wake' so the orchestrator runs the full interrupt path
      // (abort run, cancel pending confirmation, fresh turn). No pre-roll:
      // the click comes BEFORE the speech, and pre-click audio isn't for HQ.
      onWake({ preroll: false });
      break;
    case 'precache': // stock spoken lines -> synthesis cache (best-effort)
      precache(msg.texts);
      break;
    case 'stop-speech':
      stopSpeech(msg.reason || 'requested');
      break;
    case 'set-idle':
      stopSpeech('idle');
      setState('idle');
      break;
    case 'kill':
      stopSpeech('kill');
      setState('idle');
      break;
  }
});
