'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

// Add your local police / fire / EMS feeds by Broadcastify ID using the "Add a
// feed" form below. Streaming only starts when you press play — HQ makes no
// calls until then.
const DEFAULT_FEEDS = [];

const streamUrl = (id) => `https://broadcastify.cdnstream1.com/${id}`;
const feedPage = (id) => `https://www.broadcastify.com/listen/feed/${id}`;

function Eq() {
  return (
    <span className="eq" aria-hidden="true">
      <span /><span /><span /><span />
    </span>
  );
}

export default function Scanner() {
  const [custom, setCustom] = useState([]);
  const [saveErr, setSaveErr] = useState(null);
  const [playing, setPlaying] = useState(null); // feed id
  const [status, setStatus] = useState('idle'); // idle | loading | live | error
  const [volume, setVolume] = useState(0.9);
  const [form, setForm] = useState({ name: '', id: '' });
  const audioRef = useRef(null);

  useEffect(() => {
    api.get('/settings').then((s) => {
      try { setCustom(JSON.parse(s.scanner_feeds || '[]')); } catch { setCustom([]); }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume, playing]);

  function play(feed) {
    const el = audioRef.current;
    if (!el) return;
    if (playing === feed.id) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      setPlaying(null);
      setStatus('idle');
      return;
    }
    setPlaying(feed.id);
    setStatus('loading');
    el.src = streamUrl(feed.id);
    el.volume = volume;
    el.play().then(() => setStatus('live')).catch(() => setStatus('error'));
  }

  // Optimistic, but a failed save must not leave a feed on screen that the DB
  // never received — it would vanish on the next reload with no explanation.
  async function saveCustom(list) {
    const prev = custom;
    setCustom(list);
    setSaveErr(null);
    try {
      await api.patch('/settings', { scanner_feeds: JSON.stringify(list) });
    } catch (e) {
      setCustom(prev);
      setSaveErr(e.message);
    }
  }
  function addCustom() {
    const id = parseInt(form.id, 10);
    if (!form.name.trim() || !id) return;
    saveCustom([...custom, { id, name: form.name.trim(), desc: 'Custom feed', custom: true }]);
    setForm({ name: '', id: '' });
  }
  function removeCustom(id) {
    saveCustom(custom.filter((f) => f.id !== id));
  }

  const feeds = [...DEFAULT_FEEDS, ...custom];
  const active = feeds.find((f) => f.id === playing);

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Scanner</h1>
          <p className="page-sub">Live police / fire / EMS radio — add your local feeds by Broadcastify ID</p>
        </div>
      </div>

      {saveErr && <div className="form-err">Could not save your feeds — {saveErr}</div>}

      {/* Now playing bar ------------------------------------------------ */}
      <div className={'now-playing' + (playing ? ' on' : '')}>
        <span className={'live-dot' + (status === 'live' ? ' live' : '')} />
        <span className="np-title">
          {active
            ? status === 'error'
              ? `Couldn't stream ${active.name} — feed may be offline`
              : `${status === 'loading' ? 'Tuning… ' : ''}${active.name}`
            : 'Nothing playing — pick a feed below'}
        </span>
        {status === 'live' && <Eq />}
        <span className="spacer" />
        <label className="vol">
          🔊
          <input
            type="range" min="0" max="1" step="0.05" value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
          />
        </label>
      </div>
      <audio ref={audioRef} onPlaying={() => setStatus('live')} onError={() => playing && setStatus('error')} />

      <div className="grid" style={{ marginTop: 16 }}>
        {feeds.map((f) => {
          const isOn = playing === f.id;
          return (
            <div key={f.id} className={'panel feed-card' + (isOn ? ' playing' : '')}>
              <div className="feed-head">
                <button
                  className={'play-btn' + (isOn ? ' on' : '')}
                  onClick={() => play(f)}
                  aria-label={isOn ? 'stop' : 'play'}
                >
                  {isOn ? '■' : '▶'}
                </button>
                <div className="feed-info">
                  <span className="feed-name">{f.name}</span>
                  <span className="feed-desc">{f.desc}</span>
                </div>
                {isOn && status === 'live' && <Eq />}
              </div>
              <div className="feed-links">
                <a href={feedPage(f.id)} target="_blank" rel="noreferrer noopener">feed page ↗</a>
                {f.custom && (
                  <Button variant="ghost" size="sm" onClick={() => removeCustom(f.id)}>✕ remove</Button>
                )}
              </div>
            </div>
          );
        })}

        {/* Police note ------------------------------------------------- */}
        <Card className="feed-card">
          <div className="feed-head">
            <span className="play-btn ext">🚓</span>
            <div className="feed-info">
              <span className="feed-name">Police on digital trunked systems</span>
              <span className="feed-desc">
                Many police departments dispatch on a P25 digital trunked system —
                not on Broadcastify. OpenMHz archives a lot of them near-live, per talkgroup.
              </span>
            </div>
          </div>
          <div className="feed-links">
            <a href="https://openmhz.com/" target="_blank" rel="noreferrer noopener">
              Find your local system on OpenMHz ↗
            </a>
          </div>
        </Card>
      </div>

      {/* Add custom feed ---------------------------------------------- */}
      <Card style={{ marginTop: 16 }}>
        <CardTitleEmber>Add a feed</CardTitleEmber>
        <div className="task-add">
          <Input
            className="flex-1 min-w-0"
            placeholder="Name — e.g. Dutchess County Fire"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <Input
            className="flex-1 min-w-0"
            style={{ maxWidth: 160 }}
            placeholder="Broadcastify feed ID"
            value={form.id}
            onChange={(e) => setForm({ ...form, id: e.target.value.replace(/\D/g, '') })}
            onKeyDown={(e) => e.key === 'Enter' && addCustom()}
          />
          <Button onClick={addCustom}>Add</Button>
        </div>
        <p className="note">
          Find feeds at broadcastify.com → the number at the end of a feed's URL is its ID.
          Audio streams straight from Broadcastify only while you're listening — nothing is stored.
        </p>
      </Card>
    </section>
  );
}
