// HQ/OS WebSocket layer. One upgrade router on the HTTP server dispatches by
// path — two WebSocketServers attached directly to the same server would BOTH
// try to answer every upgrade and 400 each other's clients.
import { WebSocketServer } from 'ws';
import { singleton } from '../runtime.js';
import { guardUpgrade } from '../net-guard.js';

// Shared across both module graphs (see backend/runtime.js). server.js calls
// attachOsWebSocket, but broadcast() is called from the agent kernel — which
// Next bundles its own copy of. Without this, that copy would see wss === null
// and every streamed agent token would be silently dropped instead of reaching
// the browser.
const state = singleton('os.ws', () => ({
  wss: null,
  routes: new Map(), // pathname -> WebSocketServer({ noServer: true })
}));

export function registerWsRoute(pathname, routeWss) {
  state.routes.set(pathname, routeWss);
}

/**
 * Own the server's upgrade event.
 *
 * `onUnhandled` receives any upgrade that is not one of ours. It is NOT
 * optional in practice: Next.js runs its dev HMR client over a WebSocket on
 * this same server, and this router used to socket.destroy() anything it did
 * not recognise — which killed that connection. The dev client then never
 * finished booting, so the app never hydrated: pages rendered as frozen server
 * HTML, clicks did nothing, and no effect ever ran.
 *
 * It never showed up under Express because Vite served the UI from its own
 * process, so there was no Next HMR socket here to destroy. Hosting Next on
 * this server is what surfaced it.
 *
 * `isLocked` is passed IN rather than imported: lock.js imports events.js, which
 * imports this file for broadcast().
 */
export function attachOsWebSocket(server, onUnhandled, isLocked = () => false) {
  state.wss = new WebSocketServer({ noServer: true });
  state.wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'os.hello', ts: Date.now() }));
  });
  registerWsRoute('/api/os/ws', state.wss);

  server.on('upgrade', (req, socket, head) => {
    // Browsers do NOT enforce same-origin on WebSocket handshakes, so a page on
    // any site could otherwise open our agent-token stream (/api/os/ws) or seize
    // the voice socket (/api/os/voice). Refuse cross-origin upgrades here — the
    // same rule the HTTP path uses. Next's own same-origin HMR socket passes.
    const verdict = guardUpgrade(req);
    if (!verdict.ok) {
      socket.write(`HTTP/1.1 ${verdict.code} Forbidden\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    // "//" is no address, and parsing it throws (server.js has the same check).
    if (!URL.canParse(req.url, 'http://localhost')) return socket.destroy();
    const { pathname } = new URL(req.url, 'http://localhost');
    const route = state.routes.get(pathname);
    if (route) {
      // The lock, applied to sockets. server.js's 423 gate runs on the 'request'
      // event and an upgrade is a different one, so a locked HQ still handed out
      // the agent-token stream. OUR routes only: Next's own socket must pass, or
      // the lock screen itself never comes up in dev.
      if (isLocked()) {
        socket.write('HTTP/1.1 423 Locked\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      route.handleUpgrade(req, socket, head, (client) => route.emit('connection', client, req));
      return;
    }
    // Not ours — hand it to Next (HMR), or close it if nobody wants it.
    if (onUnhandled) onUnhandled(req, socket, head);
    else socket.destroy();
  });
  console.log('  [os] websocket at /api/os/ws');
  return state.wss;
}

export function broadcast(msg) {
  if (!state.wss) return;
  const data = JSON.stringify(msg);
  for (const client of state.wss.clients) {
    if (client.readyState === 1 /* OPEN */) {
      try { client.send(data); } catch { /* client went away mid-send */ }
    }
  }
}
