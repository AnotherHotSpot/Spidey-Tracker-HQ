// Electron shell for HQ. It runs the existing Express backend as a child
// process using the system Node (so the built-in node:sqlite DB layer works
// exactly as it does from the CLI), then loads the app in a native window.
import { app, BrowserWindow, shell, dialog, Menu, session, ipcMain } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 8787;
const HEALTH = `http://127.0.0.1:${PORT}/api/health`;

let backend = null;
let weStartedBackend = false;
let win = null;

function ping() {
  return new Promise((resolve) => {
    const req = http.get(HEALTH, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForServer(timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await ping()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

// Ensure the app has been built. The marker is Next's BUILD_ID, not the old
// backend/public/index.html — Vite is gone and the server mounts Next.
function ensureBuilt() {
  if (existsSync(path.join(root, '.next', 'BUILD_ID'))) return true;
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['run', 'build'], { cwd: root, stdio: 'ignore', shell: process.platform === 'win32' });
  return r.status === 0;
}

function startBackend() {
  weStartedBackend = true;
  // The root server.js: it owns the listener and mounts Next as its handler.
  // NODE_ENV=production so Next serves the build ensureBuilt() just checked,
  // rather than starting a dev compiler inside the desktop app.
  backend = spawn('node', ['--no-warnings=ExperimentalWarning', path.join(root, 'server.js')], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' },
    stdio: 'ignore',
  });
  backend.on('error', (err) => {
    dialog.showErrorBox(
      'HQ V1 — could not start',
      `Failed to launch the HQ V1 server with Node.\n\n${err.message}\n\n` +
        'Make sure Node.js is installed and on your PATH.'
    );
  });
}

function killBackend() {
  if (!weStartedBackend || !backend || backend.killed) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(backend.pid), '/T', '/F']);
    } else {
      backend.kill();
    }
  } catch {
    /* ignore */
  }
}

async function ensureBackend() {
  if (await ping()) return true; // reuse an already-running server (e.g. npm start)
  ensureBuilt();
  startBackend();
  return waitForServer();
}

async function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 600,
    backgroundColor: '#080a16',
    title: 'HQ V1',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    // no-user-gesture-required lets hands-free voice arm the mic and play
    // Jarvis's spoken replies on load without a click (browser autoplay policy
    // would otherwise suspend audio output until the first interaction).
    webPreferences: {
      contextIsolation: true,
      autoplayPolicy: 'no-user-gesture-required',
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  // F11 and the in-app button both toggle borderless fullscreen (native
  // Electron fullscreen already hides the title bar/taskbar and covers the
  // whole screen). The button goes through IPC (see preload.cjs) rather
  // than the HTML5 Fullscreen API, which doesn't reliably reach the
  // BrowserWindow from this app's renderer.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });
  // Open external links (http[s] to other hosts) in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  await win.loadURL(`http://localhost:${PORT}`);
}

ipcMain.handle('toggle-fullscreen', () => {
  if (!win) return false;
  win.setFullScreen(!win.isFullScreen());
  return win.isFullScreen();
});
ipcMain.handle('is-fullscreen', () => (win ? win.isFullScreen() : false));

// Save the current page as a PDF.
//
// Built for the résumé sheet, which is laid out in real millimetres with
// `@page { size: … ; margin: 0 }` and one `[data-page]` element per sheet.
// `preferCSSPageSize` is what makes Chromium honour that instead of imposing
// its own paper size, and marginType 'none' keeps our page margins from being
// added to the printer's. Omitting headerFooter means no URL/date band — the
// one thing window.print() cannot be talked out of.
ipcMain.handle('save-pdf', async (_e, opts = {}) => {
  if (!win) return { error: 'no window' };
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save as PDF',
      defaultPath: opts.name || 'resume.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return { canceled: true };

    const data = await win.webContents.printToPDF({
      preferCSSPageSize: true,
      printBackground: true,
      margins: { marginType: 'none' },
      pageSize: opts.format === 'letter' ? 'Letter' : 'A4',
    });
    await writeFile(filePath, data);
    // Reveal rather than open: opening hands a file we just wrote to whatever
    // the OS has registered for PDFs, which is a bigger action than was asked.
    shell.showItemInFolder(filePath);
    return { ok: true, path: filePath };
  } catch (err) {
    return { error: err.message };
  }
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    // The voice orb needs getUserMedia. Electron default-allows permission
    // requests, but be explicit: grant media (mic) to our own localhost app,
    // deny everything else. Windows' OS-level mic privacy toggle still applies.
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
      cb(permission === 'media' && wc.getURL().startsWith(`http://localhost:${PORT}`));
    });
    const ok = await ensureBackend();
    if (!ok) {
      dialog.showErrorBox(
        'HQ V1',
        `Couldn't reach the HQ V1 server on port ${PORT}. Is the port free? Is Node.js installed?`
      );
      app.quit();
      return;
    }
    await createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    killBackend();
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('quit', killBackend);
}
