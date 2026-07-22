// Serve HQ from the built app — what `npm run server` does.
//
// This is PRODUCTION mode on purpose, and it restores the meaning the command
// had before the Next.js migration: the old Express server served the built
// frontend out of backend/public, it never ran a compiler.
//
// Getting this wrong is not cosmetic. server.js decides mode with
// `NODE_ENV !== 'production'`, so without this wrapper `npm run server` boots
// the Turbopack dev compiler against the real database — it compiles every page
// on demand, and it eventually dies with:
//
//   FATAL ERROR: Ineffective mark-compacts near heap limit
//   Allocation failed - JavaScript heap out of memory
//
// Measured, on the default entry point. Production mode has no compiler, so it
// starts in a second and stays flat.
//
// Use `npm run dev` while working on the UI — that is the one with HMR.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

process.env.NODE_ENV ||= 'production';

if (!existsSync(path.join(root, '.next', 'BUILD_ID'))) {
  console.error(
    '\n  No build found.\n' +
      '  `npm run server` serves the built app — run `npm run build` first,\n' +
      '  or use `npm run dev` for the auto-compiling dev server.\n'
  );
  process.exit(1);
}

// server.js owns the listener (WS upgrade, voice worker, cron) and mounts Next
// as its request handler. It listens on import.
await import('../server.js');
