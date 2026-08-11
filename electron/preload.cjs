// Bridges the renderer to main-process window control. The HTML5 Fullscreen
// API (document.documentElement.requestFullscreen()) doesn't reliably reach
// Electron's BrowserWindow in this app's config, so the on-screen fullscreen
// button calls this IPC channel instead — same path F11 already uses.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hqDesktop', {
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  isFullscreen: () => ipcRenderer.invoke('is-fullscreen'),
  // Résumé export. window.print() cannot suppress Chromium's URL/date
  // header-and-footer, which lands on every printed page of an otherwise clean
  // document; printToPDF can. The renderer falls back to window.print() when
  // this bridge isn't there (i.e. in a plain browser).
  savePdf: (opts) => ipcRenderer.invoke('save-pdf', opts),
});
