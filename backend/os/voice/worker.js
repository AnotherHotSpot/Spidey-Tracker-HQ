// The HQ/OS voice pipeline, in its own worker thread so model inference never
// blocks the Express event loop. Owns all four local models:
//
//   wake word (zipformer KWS) → VAD (silero) → STT (whisper) → TTS (piper/vits)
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
import { audioRoute } from './sentences.js';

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

const stt = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: SR, featureDim: 80 },
  modelConfig: {
    whisper: { encoder: paths.stt.encoder, decoder: paths.stt.decoder, language: 'en' },
    tokens: paths.stt.tokens,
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
let listenDeadline = 0;
let speechGen = 0;        // bumped on barge-in/kill: stale speak items drop
let wakeSeq = 0;          // bumped on every wake; echoed back on 'speak' to drop in-flight stragglers
let speakQueue = [];      // [{ gen, id, text }]
let speakEndPending = false;
let synthesizing = false;

function setState(s) {
  if (state === s) return;
  state = s;
  post({ type: 'state', state: s });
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

function onWake() {
  stopSpeech('barge-in');
  wakeSeq++;
  vad.reset();
  vad.clear();
  sawSpeech = false;
  listenDeadline = Date.now() + listenWindowMs;
  setState('listening');
  post({ type: 'wake', seq: wakeSeq });
}

// ---- listening / STT ----------------------------------------------------------

function feedVad(f32) {
  vad.acceptWaveform(f32);
  if (!sawSpeech && vad.isDetected()) {
    sawSpeech = true;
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
    setState('thinking');
    const secs = utterance.length / SR;
    const started = Date.now();
    const stream = stt.createStream();
    stream.acceptWaveform({ samples: utterance, sampleRate: SR });
    stt.decode(stream);
    const text = (stt.getResult(stream).text || '').trim();
    post({ type: 'transcript', text, audio_secs: Math.round(secs * 10) / 10, stt_ms: Date.now() - started });
    return;
  }
  if (!sawSpeech && Date.now() > listenDeadline) {
    setState('idle');
    post({ type: 'listen-timeout' });
  }
}

// ---- speaking / TTS ------------------------------------------------------------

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
    try {
      await ttsReady;
      audio = await synth(item.text);
    } catch (e) {
      post({ type: 'error', error: `tts: ${e.message}` });
      continue;
    }
    if (item.gen !== speechGen) continue; // barged in mid-synthesis
    const i16 = f32ToI16(audio.samples);
    post(
      { type: 'audio', id: item.id, sampleRate: audio.sampleRate, buf: i16.buffer },
      [i16.buffer]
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
  try {
    await ttsReady;
    const audio = await synth(msg.text);
    const i16 = f32ToI16(audio.samples);
    post({ type: 'synth-result', id: msg.id, sampleRate: audio.sampleRate, buf: i16.buffer }, [i16.buffer]);
  } catch (e) {
    post({ type: 'synth-result', id: msg.id, error: `tts: ${e.message}` });
  }
}

// ---- message loop ---------------------------------------------------------------

parentPort.on('message', (msg) => {
  if (msg.type === 'audio') {
    const f32 = int16ToFloat32(msg.buf);
    // The wake word is scored in every state EXCEPT 'listening' (there the user
    // is mid-utterance and feedVad owns the audio). audioRoute is the single
    // gate: while idle after a stand-down it returns 'ignore', so non-wake
    // speech is never transcribed — only the wake word re-opens the session.
    const wakeDetected = state !== 'listening' && feedKws(f32);
    switch (audioRoute(state, { wakeDetected, vadBargeIn })) {
      case 'transcribe':
        feedVad(f32);
        break;
      case 'wake':
        onWake();
        break;
      case 'barge-check':
        vad.acceptWaveform(f32);
        if (vad.isDetected()) { vad.reset(); vad.clear(); onWake(); }
        break;
      // 'ignore': gated off — nothing to do.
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
      speakQueue.push({ gen: speechGen, id: msg.id, text: msg.text });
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
      listenDeadline = Date.now() + (msg.windowMs || listenWindowMs);
      setState('listening');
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
