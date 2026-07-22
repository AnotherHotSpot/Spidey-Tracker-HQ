// The embedding child-process host. SERVER GRAPH ONLY — imported by server.js
// and nothing else. Never import this from anything app/ can reach: Turbopack
// statically traces child_process.fork() targets and fails the build (the
// same reason voice/index.js is quarantined behind voice/bridge.js).
//
// WHY A CHILD PROCESS (do not inline this into the server): transformers.js
// loads the native onnxruntime-node at first use. In the server process the
// sherpa-onnx voice worker has already mapped ITS bundled onnxruntime into the
// shared address space, so the binding fails with "The operating system cannot
// run %1" — which is exactly how the vault sat at embedded=0 with vectors:true.
// Same collision, same fix, as voice/kokoro.js → kokoro-proc.mjs.
//
// The model caches under data/os/models/hf; the one-time download happens on
// first use. After that everything is offline — no text leaves the machine.
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { live } from './embedder.js';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'embed-proc.mjs');

/** Publish the embed implementation into the registry. Fork happens lazily. */
export function startEmbedderHost() {
  if (live.impl) return live.impl;

  const state = {
    child: null,
    ready: null, // promise: resolves when the child reports ready
    waiters: new Map(), // id -> { resolve, reject }
    seq: 0,
    initError: null, // fatal model-load failure — cached, fail fast forever
  };

  function ensureChild() {
    if (state.initError) return Promise.reject(state.initError);
    if (state.ready) return state.ready;

    const child = fork(CHILD, [], {
      serialization: 'advanced', // ships Float32Arrays efficiently (not JSON)
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    child.unref(); // never keep the server alive on the embedder alone
    child.channel?.unref?.(); // the IPC channel holds its own ref
    state.child = child;

    state.ready = new Promise((resolve, reject) => {
      const onFirst = (m) => {
        if (m?.type === 'ready') resolve();
        else if (m?.type === 'error') {
          // The model itself failed to load (missing/no network): permanent.
          state.initError = new Error(m.error);
          reject(state.initError);
        }
      };
      child.once('message', onFirst);
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`embed child exited (${code}) before ready`)));
    });

    child.on('message', (m) => {
      if (m?.type !== 'result') return;
      const w = state.waiters.get(m.id);
      if (!w) return;
      state.waiters.delete(m.id);
      if (m.error) w.reject(new Error(m.error));
      else w.resolve(m.vectors);
    });
    child.on('exit', () => {
      for (const w of state.waiters.values()) w.reject(new Error('embed child exited'));
      state.waiters.clear();
      // A crash AFTER ready is transient (OOM, kill): allow a respawn on the
      // next call. An init failure stays cached via initError above.
      state.child = null;
      state.ready = null;
    });

    return state.ready;
  }

  live.impl = {
    async embed(texts) {
      await ensureChild();
      const id = state.seq++;
      return new Promise((resolve, reject) => {
        state.waiters.set(id, { resolve, reject });
        try { state.child.send({ type: 'embed', id, texts }); }
        catch (e) { state.waiters.delete(id); reject(e); }
      });
    },
    async ready() {
      try {
        await ensureChild();
        return true;
      } catch {
        return false;
      }
    },
    async error() {
      try {
        await ensureChild();
        return '';
      } catch (e) {
        return e?.message || String(e);
      }
    },
  };
  return live.impl;
}
