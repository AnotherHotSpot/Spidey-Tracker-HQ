// HQ/OS voice model fetcher — `npm run os:models`. Pulls the four local
// models (wake word, VAD, STT, TTS) from the official sherpa-onnx releases
// into data/os/models/ (gitignored). Idempotent: present models are skipped.
// This is a one-time setup download, NOT a runtime call — the voice pipeline
// itself never touches the network.
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOsConfig } from '../config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const MODELS_DIR = path.join(root, 'data', 'os', 'models');

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

// The TTS voice is config-driven: any Piper voice published on the sherpa-onnx
// tts-models release works. Set [voice] tts_voice in config/os.toml, run
// `npm run os:models`, restart HQ. Old voice dirs stay on disk, so switching
// back is instant.
const TTS_VOICE = getOsConfig().voice.tts_voice || 'en_GB-alan-medium';

export const MODELS = {
  kws: {
    dir: 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
    url: `${RELEASES}/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2`,
    archive: true,
    check: 'tokens.txt',
  },
  vad: {
    dir: '.', // single file
    url: `${RELEASES}/asr-models/silero_vad.onnx`,
    archive: false,
    file: 'silero_vad.onnx',
  },
  stt: {
    dir: 'sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming',
    url: `${RELEASES}/asr-models/sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming.tar.bz2`,
    archive: true,
    check: 'tokens.txt',
  },
  tts: {
    dir: `vits-piper-${TTS_VOICE}`,
    url: `${RELEASES}/tts-models/vits-piper-${TTS_VOICE}.tar.bz2`,
    archive: true,
    check: `${TTS_VOICE}.onnx`,
  },
};

export function modelPaths() {
  const kws = path.join(MODELS_DIR, MODELS.kws.dir);
  const stt = path.join(MODELS_DIR, MODELS.stt.dir);
  const tts = path.join(MODELS_DIR, MODELS.tts.dir);
  return {
    kws: {
      encoder: path.join(kws, 'encoder-epoch-12-avg-2-chunk-16-left-64.onnx'),
      decoder: path.join(kws, 'decoder-epoch-12-avg-2-chunk-16-left-64.onnx'),
      joiner: path.join(kws, 'joiner-epoch-12-avg-2-chunk-16-left-64.onnx'),
      tokens: path.join(kws, 'tokens.txt'),
      dir: kws,
    },
    vad: path.join(MODELS_DIR, 'silero_vad.onnx'),
    stt: {
      encoder: path.join(stt, 'encoder.int8.onnx'),
      decoder: path.join(stt, 'decoder.int8.onnx'),
      joiner: path.join(stt, 'joiner.int8.onnx'),
      tokens: path.join(stt, 'tokens.txt'),
    },
    tts: {
      model: path.join(tts, `${TTS_VOICE}.onnx`),
      tokens: path.join(tts, 'tokens.txt'),
      dataDir: path.join(tts, 'espeak-ng-data'),
    },
  };
}

export function modelsPresent() {
  const p = modelPaths();
  return [p.kws.encoder, p.vad, p.stt.encoder, p.tts.model].every((f) => existsSync(f));
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  return statSync(dest).size;
}

async function fetchOne(name, spec) {
  const marker = spec.archive
    ? path.join(MODELS_DIR, spec.dir, spec.check)
    : path.join(MODELS_DIR, spec.file);
  if (existsSync(marker)) {
    console.log(`[models] ${name}: already present`);
    return;
  }
  mkdirSync(MODELS_DIR, { recursive: true });
  if (!spec.archive) {
    console.log(`[models] ${name}: downloading ${spec.url}`);
    const size = await download(spec.url, path.join(MODELS_DIR, spec.file));
    console.log(`[models] ${name}: done (${(size / 1e6).toFixed(1)} MB)`);
    return;
  }
  const tmp = path.join(MODELS_DIR, `${spec.dir}.tar.bz2`);
  console.log(`[models] ${name}: downloading ${spec.url}`);
  const size = await download(spec.url, tmp);
  console.log(`[models] ${name}: extracting (${(size / 1e6).toFixed(1)} MB)`);
  // Windows 10+/mac/linux tar auto-detects bz2.
  execFileSync('tar', ['-xf', tmp, '-C', MODELS_DIR], { stdio: 'inherit' });
  rmSync(tmp);
  console.log(`[models] ${name}: done`);
}

// Kokoro-82M (kokoro-js) caches through transformers.js into data/os/models/hf.
// Only fetched when tts_engine = "kokoro" (the default). ~330MB at the default
// fp32 precision (~90MB if you drop kokoro_dtype to q8).
export async function downloadKokoro() {
  const { getOsConfig } = await import('../config.js');
  const v = getOsConfig().voice;
  if (v.tts_engine === 'piper') {
    console.log('[models] kokoro: skipped (tts_engine = piper)');
    return;
  }
  console.log(`[models] kokoro: fetching Kokoro-82M (${v.kokoro_dtype}) — voice ${v.kokoro_voice}…`);
  // Load directly on the main thread (native 'cpu' works here) just to populate
  // kokoro-js's model cache; at runtime the voice worker uses a child process.
  const { KokoroTTS } = await import('kokoro-js');
  await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: v.kokoro_dtype, device: 'cpu' });
  console.log('[models] kokoro: done');
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href;
if (isMain) {
  for (const [name, spec] of Object.entries(MODELS)) {
    await fetchOne(name, spec);
  }
  await downloadKokoro();
  console.log(`[models] all voice models ready in ${MODELS_DIR}`);
}
