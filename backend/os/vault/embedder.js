// The Next-safe face of the embedding pipeline.
//
// WHY THIS FILE DOES NOT FORK (do not merge embed-host.js back in): this
// module is imported by search.js and brain/store.js, which app/api routes
// bundle — and Turbopack statically traces child_process.fork() targets, so a
// fork('./embed-proc.mjs') here fails the build outright ("Module not found"),
// exactly like the voice worker did. Same split as voice/bridge.js: routes
// import THIS, and the live implementation is read out of the process-wide
// registry (backend/runtime.js), which embed-host.js populates from server.js's
// module graph at boot.
//
//   search.js / brain  ──imports──►  embedder.js ──registry──►  embed-host.js
//                                                               (child process)
import { singleton } from '../../runtime.js';

export const EMBED_DIM = 384;

/** Set by embed-host.js#startEmbedderHost: { embed(texts), ready(), error() }. */
export const live = singleton('os.vault.embedder', () => ({ impl: null }));

const NOT_RUNNING = 'embedder host not running (server boot starts it)';

/** Embed an array of strings -> array of Float32Array(384), L2-normalized. */
export async function embed(texts) {
  if (!live.impl) throw new Error(NOT_RUNNING);
  return live.impl.embed(texts);
}

export async function embedderReady() {
  return live.impl ? live.impl.ready() : false;
}

/** The current failure's message, for diagnostics ('' when healthy). */
export async function embedderError() {
  return live.impl ? live.impl.error() : NOT_RUNNING;
}
