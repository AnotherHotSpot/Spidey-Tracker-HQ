// Shared Apple Music (MusicKit JS) state — a module singleton so the global
// mini-player and the Music page stay in sync. Loads MusicKit from Apple's CDN
// only when first used; everything degrades gracefully when unconfigured.
import { useEffect, useReducer } from 'react';

const CDN = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
const CACHE_KEY = 'hq_music_library';
const DAY = 24 * 3600 * 1000;

let music = null;
let scriptPromise = null;

const state = {
  phase: 'idle',        // idle | loading | unconfigured | ready | error
  authorized: false,
  error: null,
  nowPlaying: null,     // { title, artist, album, artwork, durationMs }
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  shuffle: false,
  repeat: 0,            // 0 none | 1 one | 2 all
  library: [],
  librarySyncedAt: null,
  loadingLibrary: false,
};

const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
function set(patch) { Object.assign(state, patch); emit(); }

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function getState() { return state; }

// React hook — re-renders on any store change.
export function useMusic() {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => subscribe(force), []);
  return state;
}

function artURL(artwork, size = 120) {
  if (!artwork?.url) return null;
  return artwork.url.replace('{w}', size).replace('{h}', size).replace('{f}', 'jpg');
}

function loadScript() {
  if (window.MusicKit) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = CDN;
    s.async = true;
    s.addEventListener('load', () => {
      if (window.MusicKit) resolve();
      else document.addEventListener('musickitloaded', () => resolve(), { once: true });
    });
    s.addEventListener('error', () => reject(new Error('Could not load MusicKit from Apple.')));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

function snapshotNowPlaying() {
  const it = music?.nowPlayingItem;
  if (!it) return null;
  const a = it.attributes || it;
  return {
    title: a.name || it.title,
    artist: a.artistName || it.artistName,
    album: a.albumName,
    artwork: artURL(a.artwork || it.artwork, 120),
    durationMs: a.durationInMillis,
  };
}

function wireEvents() {
  const PS = window.MusicKit.PlaybackStates;
  music.addEventListener('nowPlayingItemDidChange', () => set({ nowPlaying: snapshotNowPlaying() }));
  music.addEventListener('playbackStateDidChange', () =>
    set({ isPlaying: music.playbackState === PS.playing }));
  music.addEventListener('playbackTimeDidChange', () =>
    set({ currentTime: music.currentPlaybackTime || 0, duration: music.currentPlaybackDuration || 0 }));
  music.addEventListener('authorizationStatusDidChange', () =>
    set({ authorized: !!music.isAuthorized }));
}

// Configure MusicKit once (fetches the signed developer token from our backend).
export async function initMusic() {
  if (music) return music;
  if (state.phase === 'loading') return null;
  set({ phase: 'loading', error: null });
  let cfg;
  try { cfg = await (await fetch('/api/music/token')).json(); }
  catch { set({ phase: 'error', error: 'Music backend unreachable.' }); return null; }
  if (!cfg.configured) { set({ phase: 'unconfigured' }); return null; }
  try {
    await loadScript();
    await window.MusicKit.configure({ developerToken: cfg.token, app: { name: 'HQ', build: '1.0' } });
    music = window.MusicKit.getInstance();
    wireEvents();
    set({
      phase: 'ready',
      authorized: !!music.isAuthorized,
      shuffle: !!music.shuffleMode,
      repeat: music.repeatMode || 0,
    });
    if (music.isAuthorized) loadLibrary();
    return music;
  } catch (e) {
    set({ phase: 'error', error: e.message });
    return null;
  }
}

export async function authorize() {
  const m = await initMusic();
  if (!m) return;
  try {
    await m.authorize();
    set({ authorized: true });
    loadLibrary(true);
  } catch (e) {
    set({ error: e.message });
  }
}

export async function unauthorize() {
  if (!music) return;
  try { await music.unauthorize(); } catch { /* ignore */ }
  try { localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
  set({ authorized: false, library: [], librarySyncedAt: null, nowPlaying: null, isPlaying: false });
}

// Pull the whole library, paginated. Cached in localStorage; auto-refreshes
// once a day so newly-added songs show up.
export async function loadLibrary(force = false) {
  if (!music || !music.isAuthorized) return;
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (cached && Date.now() - cached.at < DAY) {
        set({ library: cached.songs, librarySyncedAt: cached.at });
        return;
      }
    } catch { /* fall through to fetch */ }
  }
  set({ loadingLibrary: true });
  const songs = [];
  try {
    let offset = 0;
    for (let guard = 0; guard < 500; guard++) { // up to 50k songs
      const r = await music.api.music('/v1/me/library/songs', { limit: 100, offset });
      const data = r?.data?.data || [];
      for (const s of data) {
        const a = s.attributes || {};
        songs.push({
          id: s.id,
          name: a.name || 'Unknown',
          artist: a.artistName || '',
          album: a.albumName || '',
          artwork: artURL(a.artwork, 80),
          durationMs: a.durationInMillis || 0,
        });
      }
      if (data.length < 100) break;
      offset += 100;
      set({ library: [...songs] }); // progressive fill for big libraries
    }
    const at = Date.now();
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at, songs })); } catch { /* quota */ }
    set({ library: songs, librarySyncedAt: at, loadingLibrary: false });
  } catch (e) {
    set({ loadingLibrary: false, error: 'Could not load library: ' + e.message });
  }
}

export async function playSong(song) {
  if (!music) return;
  const ids = state.library.map((s) => s.id);
  const startWith = Math.max(0, state.library.findIndex((s) => s.id === song.id));
  try {
    await music.setQueue({ songs: ids, startWith });
    await music.play();
  } catch (e) {
    set({ error: 'Playback error: ' + e.message });
  }
}

export const controls = {
  toggle: async () => {
    if (!music) return;
    if (state.isPlaying) await music.pause();
    else await music.play();
  },
  next: () => music?.skipToNextItem(),
  prev: () => music?.skipToPreviousItem(),
  seek: (t) => music?.seekToTime(t),
  toggleShuffle: () => {
    if (!music) return;
    const v = music.shuffleMode ? 0 : 1;
    music.shuffleMode = v;
    set({ shuffle: !!v });
  },
  cycleRepeat: () => {
    if (!music) return;
    const next = (music.repeatMode + 1) % 3;
    music.repeatMode = next;
    set({ repeat: next });
  },
};

export function fmtTime(sec) {
  if (!sec || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
