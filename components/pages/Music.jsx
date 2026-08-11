'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import {
  useMusic, initMusic, authorize, unauthorize, loadLibrary, playSong, fmtTime,
} from '@/lib/musicStore';

// Optional legacy embeds (paste a share link) kept as a secondary section.
function toEmbed(raw) {
  let u;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.hostname === 'music.apple.com' || u.hostname === 'embed.music.apple.com') {
    u.hostname = 'embed.music.apple.com';
    const single = u.searchParams.has('i') || u.pathname.includes('/song/');
    return { src: u.toString(), height: single ? 175 : 450 };
  }
  if (u.hostname === 'open.spotify.com') {
    const parts = u.pathname.replace(/^\/embed/, '').split('/').filter(Boolean);
    if (parts.length >= 2) {
      return { src: `https://open.spotify.com/embed/${parts[0]}/${parts[1]}`, height: parts[0] === 'track' ? 152 : 352 };
    }
  }
  return null;
}

export default function Music() {
  const s = useMusic();
  const [query, setQuery] = useState('');
  const [embeds, setEmbeds] = useState([]);
  const [saveErr, setSaveErr] = useState(null);
  const [embedInput, setEmbedInput] = useState('');
  const [showEmbeds, setShowEmbeds] = useState(false);

  useEffect(() => {
    initMusic();
    api.get('/settings').then((st) => {
      try { setEmbeds(JSON.parse(st.music_embeds || '[]')); } catch { setEmbeds([]); }
    }).catch(() => {});
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return s.library;
    return s.library.filter(
      (t) => t.name.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q) || t.album.toLowerCase().includes(q)
    );
  }, [s.library, query]);
  const shown = filtered.slice(0, 400);

  // Optimistic, but it must not LIE: a failed save used to leave the new embed
  // on screen and gone on the next reload.
  async function saveEmbeds(list) {
    const prev = embeds;
    setEmbeds(list);
    setSaveErr(null);
    try {
      await api.patch('/settings', { music_embeds: JSON.stringify(list) });
    } catch (e) {
      setEmbeds(prev);
      setSaveErr(e.message);
    }
  }
  function addEmbed() {
    if (!toEmbed(embedInput)) return;
    saveEmbeds([...embeds, embedInput.trim()]);
    setEmbedInput('');
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Music</h1>
          <p className="page-sub">Your Apple Music library, playable right here</p>
        </div>
        {s.phase === 'ready' && s.authorized && (
          <div className="att-actions">
            <Button variant="ghost" size="sm" onClick={() => loadLibrary(true)} disabled={s.loadingLibrary}>
              {s.loadingLibrary ? 'Syncing…' : '↻ Refresh library'}
            </Button>
            <Button variant="ghost" size="sm" onClick={unauthorize}>Sign out</Button>
          </div>
        )}
      </div>

      {saveErr && <div className="form-err">Could not save your embeds — {saveErr}</div>}

      {/* Not configured — one-time setup instructions ------------------- */}
      {s.phase === 'unconfigured' && (
        <Card>
          <CardTitleEmber>Connect Apple Music — one-time setup</CardTitleEmber>
          <p>To play your library in HQ, add an Apple Music <b>developer token</b> — it's the app-level
            key Apple requires. You need an <b>Apple Developer account</b> and a <b>MusicKit key</b>:</p>
          <ol className="setup-steps">
            <li>In <span className="mono">developer.apple.com</span> → Certificates, IDs &amp; Profiles → <b>Keys</b>,
              create a key with <b>MusicKit</b> enabled and download the <span className="mono">AuthKey_XXXXXXXXXX.p8</span> file.</li>
            <li>Note your <b>Team ID</b> (top-right of the developer portal) and the <b>Key ID</b> (shown on the key).</li>
            <li>Put the <span className="mono">.p8</span> file in your <span className="mono">hq/</span> folder and add to <span className="mono">.env</span>:
              <pre className="env-block">APPLE_MUSIC_TEAM_ID=XXXXXXXXXX
APPLE_MUSIC_KEY_ID=YYYYYYYYYY
APPLE_MUSIC_PRIVATE_KEY_PATH=./AuthKey_YYYYYYYYYY.p8</pre>
            </li>
            <li>Restart HQ, come back here, and click <b>Connect</b>. You'll sign in to Apple Music once.</li>
          </ol>
          <p className="note">HQ signs the token locally with your key — the key never leaves your machine.
            Full-song playback works in a browser; the desktop (Electron) app may only play previews unless
            it ships with Widevine.</p>
        </Card>
      )}

      {s.phase === 'error' && (
        <Card className="text-destructive border-destructive">Music error: {s.error}</Card>
      )}

      {/* Configured but not signed in --------------------------------- */}
      {s.phase === 'ready' && !s.authorized && (
        <Card className="connect-panel">
          <span className="connect-note">♫</span>
          <CardTitleEmber>Connect your Apple Music</CardTitleEmber>
          <p className="muted">Sign in once — HQ will remember you and load your whole library.</p>
          <Button onClick={authorize}>Connect Apple Music</Button>
        </Card>
      )}

      {(s.phase === 'idle' || s.phase === 'loading') && (
        <Card className="text-muted-foreground">Loading Music…</Card>
      )}

      {/* Signed in — the library ------------------------------------- */}
      {s.phase === 'ready' && s.authorized && (
        <Card style={{ marginTop: 4 }}>
          <div className="lib-head">
            <Input
              className="flex-1 min-w-0"
              placeholder="Search your library…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <span className="lib-count">
              {s.library.length} songs
              {s.librarySyncedAt && ` · synced ${new Date(s.librarySyncedAt).toLocaleDateString()}`}
            </span>
          </div>

          {s.library.length === 0 ? (
            <p className="empty">{s.loadingLibrary ? 'Loading your songs…' : 'No songs found in your library.'}</p>
          ) : (
            <ul className="song-list">
              {shown.map((t) => {
                const isNow = s.nowPlaying && s.nowPlaying.title === t.name && s.nowPlaying.artist === t.artist;
                return (
                  <li key={t.id} className={'song-row' + (isNow ? ' playing' : '')} onClick={() => playSong(t)}>
                    {t.artwork
                      ? <img className="song-art" src={t.artwork} alt="" loading="lazy" />
                      : <span className="song-art ph">♫</span>}
                    <span className="song-main">
                      <span className="song-name">{t.name}</span>
                      <span className="song-sub">{t.artist}{t.album ? ' · ' + t.album : ''}</span>
                    </span>
                    <span className="song-dur">{fmtTime((t.durationMs || 0) / 1000)}</span>
                    <span className="song-play">{isNow && s.isPlaying ? '❚❚' : '▶'}</span>
                  </li>
                );
              })}
              {filtered.length > shown.length && (
                <li className="song-more">Showing {shown.length} of {filtered.length} — refine your search to see more.</li>
              )}
            </ul>
          )}
        </Card>
      )}

      {/* Pinned embeds (legacy, optional) ----------------------------- */}
      <Card style={{ marginTop: 16 }}>
        <CardTitleEmber className="clickable" onClick={() => setShowEmbeds(!showEmbeds)}>
          Pinned players {embeds.length ? `· ${embeds.length}` : ''} {showEmbeds ? '▾' : '▸'}
        </CardTitleEmber>
        {showEmbeds && (
          <>
            <div className="task-add" style={{ marginTop: 8 }}>
              <Input
                className="flex-1 min-w-0"
                placeholder="Paste an Apple Music or Spotify link to pin a player…"
                value={embedInput}
                onChange={(e) => setEmbedInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addEmbed()}
              />
              <Button onClick={addEmbed}>Pin</Button>
            </div>
            <div className="music-grid">
              {embeds.map((u, i) => {
                const em = toEmbed(u);
                return em ? (
                  <div key={u + i} className="music-card">
                    <iframe
                      className="music-embed" title={`embed-${i}`} src={em.src} height={em.height}
                      frameBorder="0" loading="lazy"
                      allow="autoplay *; encrypted-media *; fullscreen *; clipboard-write"
                      sandbox="allow-forms allow-popups allow-same-origin allow-scripts allow-storage-access-by-user-activation allow-top-navigation-by-user-activation"
                    />
                    <Button variant="ghost" size="sm" className="music-remove" onClick={() => saveEmbeds(embeds.filter((_, x) => x !== i))}>✕ unpin</Button>
                  </div>
                ) : null;
              })}
            </div>
          </>
        )}
      </Card>
    </section>
  );
}
