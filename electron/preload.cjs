// Bridges the renderer to main-process window control. The HTML5 Fullscreen
// API (document.documentElement.requestFullscreen()) doesn't reliably reach
// Electron's BrowserWindow in this app's config, so the on-screen fullscreen
// button calls this IPC channel instead — same path F11 already uses.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hqDesktop', {
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  isFullscreen: () => ipcRenderer.invoke('is-fullscreen'),
});
