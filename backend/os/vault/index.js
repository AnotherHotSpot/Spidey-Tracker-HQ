// Vault bridge orchestrator: initial scan + chokidar watcher with ~2s
// debounce (Obsidian save churn), incremental reindex, status. With no
// vault.path configured this module starts nothing.
import { existsSync } from 'node:fs';
import chokidar from 'chokidar';
import { singleton } from '../../runtime.js';
import { getOsConfig } from '../config.js';
import { initVectorTable, scanVault, indexFile, removeNote, relPath, status } from './store.js';
import { keywordMode, resetKeywordIndex } from './keyword-index.js';
import { fts5Available } from '../../lib/sqlite-caps.js';
import { db } from '../db.js';
import { emit } from '../events.js';

const DEBOUNCE_MS = 2000;

// Shared across both module graphs (backend/runtime.js): startVault() runs in
// the server graph, but /api/os/vault/{status,reindex} run in Next's bundle.
// With per-graph `let`s the route copy reported watching:false / last_scan:null
// forever, and its `scanning` flag couldn't guard against a concurrent scan.
const state = singleton('os.vault.watch', () => ({
  watcher: null,
  scanning: false,
  lastScan: null,
  pending: new Map(), // abs path -> debounce timer
}));

export function vaultConfigured() {
  const p = getOsConfig().vault.path;
  return Boolean(p && existsSync(p));
}

export function vaultStatus() {
  return {
    configured: vaultConfigured(),
    path: getOsConfig().vault.path || null,
    watching: Boolean(state.watcher),
    scanning: state.scanning,
    last_scan: state.lastScan,
    ...status(),
  };
}

export async function rescan() {
  if (!vaultConfigured() || state.scanning) return vaultStatus();
  state.scanning = true;
  try {
    // A Node upgrade can add FTS5 to a vault that was indexed without it (see
    // keyword-index.js). Take the upgrade here and only here: rebuilding the
    // keyword table throws its rows away, so it has to be paired with a full
    // re-index, and a full re-index is exactly what this function is.
    if (keywordMode() === 'like' && fts5Available(db)) {
      resetKeywordIndex();
      // indexFile() skips a note whose hash matches. Clearing the hashes makes
      // every note count as changed, without dropping the rows (or the chunk
      // embeddings hanging off them).
      db.prepare("UPDATE os_vault_notes SET hash = ''").run();
      console.log('  [os/vault] FTS5 is available now — rebuilding the keyword index.');
    }
    const res = scanVault(getOsConfig().vault.path);
    state.lastScan = { at: new Date().toISOString(), indexed: res.indexed, removed: res.removed };
    return vaultStatus();
  } finally {
    state.scanning = false;
  }
}

function debounced(abs, fn) {
  clearTimeout(state.pending.get(abs));
  state.pending.set(abs, setTimeout(() => {
    state.pending.delete(abs);
    try { fn(); } catch (e) { console.warn('[os/vault] reindex failed:', e.message); }
  }, DEBOUNCE_MS));
}

export function startVault() {
  const cfg = getOsConfig().vault;
  if (!vaultConfigured()) {
    if (cfg.path) console.warn(`[os/vault] vault.path does not exist: ${cfg.path}`);
    return null;
  }
  initVectorTable();

  // Initial scan off the boot path — the server comes up immediately.
  setTimeout(() => {
    rescan().then((s) =>
      console.log(`  [os/vault] indexed ${s.notes} notes, ${s.links} links, ${s.chunks} chunks (vectors: ${s.vectors})`)
    ).catch((e) => console.error('[os/vault] initial scan failed:', e));
  }, 500);

  state.watcher = chokidar.watch(cfg.path, {
    ignored: (p) => /[\\/]\./.test(p.slice(cfg.path.length)), // dot dirs/files (.obsidian, .git)
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 800, pollInterval: 200 },
  });
  const onChange = (abs) => {
    if (!/\.md$/i.test(abs)) return;
    debounced(abs, () => {
      const r = indexFile(cfg.path, abs);
      if (r === 'indexed') {
        emit({
          source: 'vault', kind: 'vault.note_indexed', actor: 'system',
          ref: { type: 'note', id: relPath(cfg.path, abs) },
        });
      }
    });
  };
  state.watcher.on('add', onChange);
  state.watcher.on('change', onChange);
  state.watcher.on('unlink', (abs) => {
    if (!/\.md$/i.test(abs)) return;
    debounced(abs, () => removeNote(relPath(cfg.path, abs)));
  });
  console.log(`  [os/vault] watching ${cfg.path}`);
  return state.watcher;
}
