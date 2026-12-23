import { createRequire } from 'node:module';

const { version } = createRequire(import.meta.url)('./package.json');

/** @type {import('next').NextConfig} */
const nextConfig = {
  // HQ is served by our own Node server (server.js), never by `next start` on
  // its own — the WebSocket upgrade, the voice worker and the cron/vault
  // singletons all need a process that owns the HTTP server. See server.js.
  //
  // These must NOT be bundled. They are native addons, load native SQLite
  // extensions, or spawn subprocesses; webpack/Turbopack tracing either breaks
  // them outright or (worse) gives Next's module graph its own copy, which
  // would fork the singletons the agent layer depends on.
  serverExternalPackages: [
    'sqlite-vec',
    'sherpa-onnx-node',
    '@anthropic-ai/claude-agent-sdk',
    '@huggingface/transformers',
    'node-notifier',
    'node-cron',
    'chokidar',
    'ws',
    'pdf-parse',
    'mammoth',
  ],

  // NOTE: maplibre-gl must NOT go in transpilePackages.
  //
  // Upstream's next.config.ts lists it, but doing that here makes Turbopack
  // descend into maplibre's worker bootstrap, which builds its worker from a
  // Blob containing `new URL(e, import.meta.url)`. That is deliberately dynamic
  // and unresolvable at build time, so the build dies with
  // "Module not found: Can't resolve <dynamic>". Left alone, the package's own
  // prebuilt ESM is used as-is and the worker resolves at runtime.
  //
  // react-map-gl is a dependency of the vendored tree but nothing imports it —
  // OsirisMap.tsx drives maplibre directly.

  // The sidebar prints the running version (was `import pkg from package.json`
  // in the old Layout.jsx — which dragged package.json into the client bundle).
  env: { HQ_VERSION: version },

  // ONE build worker, deliberately.
  //
  // "Collecting page data" evaluates every route module, which imports
  // backend/os/db.js — and that runs runMigrations() at module scope. With the
  // default ~7 parallel workers, seven processes race to migrate the same
  // SQLite file and the build dies with ERR_SQLITE_ERROR: database is locked.
  // It was intermittent, which is worse than always failing.
  //
  // scripts/build.mjs already points the build at a throwaway database so it
  // never touches data/hq.db; this stops the workers fighting each other over
  // that throwaway. Costs a little build time on a 22-page app.
  //
  // The deeper fix is to stop running migrations on import and let server.js
  // own them at boot — worth doing, but it touches DB init and deserves its own
  // change rather than riding along with the migration.
  experimental: { cpus: 1 },

  // Next's picture helper (/_next/image) stays off. HQ uses no next/image, and
  // the helper fetches the address it is given INSIDE the server, past every
  // gate in server.js. Off, it answers 404 (web-boundary.test.js).
  images: { unoptimized: true },
};

export default nextConfig;
