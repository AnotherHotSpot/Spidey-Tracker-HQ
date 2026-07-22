// One-command launcher: build the app (if needed) and start the server.
//   node run.js            -> build if missing, serve
//   node run.js --build    -> force a fresh build first
//
// This deliberately does NOT open a browser — HQ is used as the Electron
// desktop app (`npm run app`), and by design there is no browser version. This
// just runs the local server the desktop window connects to.
//
// Production by default: NODE_ENV=production makes server.js boot Next in
// production mode, which is why the build has to exist first. `npm run dev`
// is the one to use while working on the UI.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
// The Next build manifest, not backend/public/index.html — Vite is gone.
const buildMarker = path.join(root, '.next', 'BUILD_ID');
const forceBuild = process.argv.includes('--build');

process.env.NODE_ENV ||= 'production';

if (forceBuild || !existsSync(buildMarker)) {
  console.log('› Building…');
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const r = spawnSync(npx, ['next', 'build'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error('Build failed.');
    process.exit(r.status ?? 1);
  }
}

// server.js owns the listener (WS upgrade, voice worker, cron) and mounts Next
// as its request handler. It listens on import. No browser is opened — the
// Electron desktop window (`npm run app`) is the only front end.
await import('./server.js');
