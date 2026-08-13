'use client';

import { useEffect, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import EmailTemplates from '@/components/EmailTemplates';
import DataBackup from '@/components/DataBackup';
import { devTabsOn } from '@/lib/devtabs';
import { handsFreeOn } from '@/components/os/VoiceOrb';
import LockSettings from '@/components/os/LockSettings';

export default function Settings() {
  const [settings, setSettings] = useState(null);
  const [name, setName] = useState('');
  const [weatherLoc, setWeatherLoc] = useState('');
  const [weatherUnit, setWeatherUnit] = useState('f');
  const [msg, setMsg] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  // Both read localStorage, which does not exist during Next's prerender.
  // Start from each flag's documented default, then hydrate from storage on
  // mount — so the server HTML and the first client render agree.
  const [dev, setDev] = useState(false);
  const [handsFree, setHandsFree] = useState(true);
  useEffect(() => {
    setDev(devTabsOn());
    setHandsFree(handsFreeOn());
  }, []);
  const [voiceHealth, setVoiceHealth] = useState(null);
  // The AI master switch, mirrored here (not only in Spidey Settings) because
  // Spidey Settings lives in the OS group — which lite mode hides. Without a
  // control on this page a lite install has no way back to the AI in the UI.
  const [aiOn, setAiOn] = useState(null); // null until /os/config answers

  async function toggleAi(on) {
    const before = aiOn;
    setAiOn(on); // optimistic: the switch should feel instant
    try {
      await api.patch('/os/config', { path: 'agent.enabled', value: on });
      setMsg(on ? 'AI on — reload to see Spidey.' : 'AI off — reload to hide it.');
    } catch (e) {
      setAiOn(before);
      setMsg(`Could not save — ${e.message}`);
    }
  }

  function toggleDev(on) {
    setDev(on);
    localStorage.setItem('hq_dev_tabs', on ? '1' : '0');
    window.dispatchEvent(new Event('hq-devtabs')); // live sidebar update
  }

  function toggleHandsFree(on) {
    setHandsFree(on);
    localStorage.setItem('hq_voice_handsfree', on ? '1' : '0');
    window.dispatchEvent(new Event('hq-handsfree')); // arms/keeps the mic live
  }

  useEffect(() => {
    // Was a bare .then(): a failed load left the page on "Loading…" forever.
    api.get('/settings').then((s) => {
      setSettings(s);
      setName(s.user_name || '');
      setWeatherLoc(s.weather_location || '');
      setWeatherUnit((s.weather_unit || 'f').toLowerCase() === 'c' ? 'c' : 'f');
    }).catch((e) => setLoadErr(e.message));
    api.get('/os/health').then(setVoiceHealth).catch(() => {});
    api.get('/os/config').then((c) => setAiOn(c?.agent?.enabled !== false)).catch(() => {});
  }, []);

  // Both said "Saved." unconditionally — including when the save had failed.
  async function save(patch) {
    try {
      await api.patch('/settings', patch);
      setMsg('Saved.');
    } catch (e) {
      setMsg(`Could not save — ${e.message}`);
    }
  }
  const saveName = () => save({ user_name: name });
  const saveWeather = () => save({ weather_location: weatherLoc.trim(), weather_unit: weatherUnit });

  if (loadErr) return <Card className="text-destructive border-destructive">Couldn’t load settings — {loadErr}</Card>;
  if (!settings) return <Card className="text-muted-foreground">Loading…</Card>;

  return (
    <section>
      <div className="page-head">
        <h1 className="page-title">Settings</h1>
        {msg && <Badge>{msg}</Badge>}
      </div>

      <div className="grid">
        <Card>
          <CardTitleEmber>Profile</CardTitleEmber>
          <label className="field">
            <span>Your name (used in greetings &amp; email templates)</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="form-actions">
            <span className="spacer" />
            <Button onClick={saveName}>Save</Button>
          </div>
        </Card>

        <Card>
          <CardTitleEmber>Weather</CardTitleEmber>
          <label className="field">
            <span>Location (city) — used for the temperature on your Today screen</span>
            <Input
              list="dl-locations"
              placeholder="e.g. Chicago, London, Tokyo"
              value={weatherLoc}
              onChange={(e) => setWeatherLoc(e.target.value)}
            />
          </label>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}>
            <input
              type="checkbox"
              checked={weatherUnit === 'c'}
              onChange={(e) => setWeatherUnit(e.target.checked ? 'c' : 'f')}
              style={{ width: 'auto' }}
            />
            <span>Use Celsius (off = Fahrenheit)</span>
          </label>
          <p className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
            If your browser shares its location, HQ uses that automatically and this is just a fallback.
            Weather is fetched from Open-Meteo — the only network call besides World news.
          </p>
          <div className="form-actions">
            <span className="spacer" />
            <Button onClick={saveWeather}>Save</Button>
          </div>
        </Card>

        <Card>
          <CardTitleEmber>AI</CardTitleEmber>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <input
              type="checkbox"
              checked={aiOn !== false}
              disabled={aiOn === null}
              onChange={(e) => toggleAi(e.target.checked)}
              style={{ width: 'auto' }}
            />
            <span>Enable the AI (Spidey, voice, the brain)</span>
          </label>
          <p className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
            {aiOn === false
              ? 'Lite mode: HQ runs with no AI at all. Everything else — calendar, classes, tasks, budget, habits, résumé, internships, the map — works exactly the same. Turn this on once you have a brain installed (`npm run os:model` sets up the free local one).'
              : 'Off turns the whole AI off: no agent, no voice, no nightly brain, no AI-assisted import or map analyst. Nothing else in HQ changes, and no model is ever contacted. Reload the page after changing this.'}
          </p>
        </Card>

        {/* Voice is a way to reach the agent; with the AI off there is nothing
            on the other end, so the card goes rather than sitting there inert. */}
        {aiOn !== false && (
          <Card>
            <CardTitleEmber>Voice</CardTitleEmber>
            <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <input type="checkbox" checked={handsFree} onChange={(e) => toggleHandsFree(e.target.checked)} style={{ width: 'auto' }} disabled={voiceHealth && !voiceHealth.voice} />
              <span>Hands-free — always listen for “{voiceHealth?.wake_word || 'Spidey'}”</span>
            </label>
            <p className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
              {voiceHealth && !voiceHealth.voice
                ? 'Voice is off in config/os.toml — enable it there first.'
                : 'When on, the mic arms automatically on every load, so you never click — just say her name. The first time in a browser may ask for microphone permission once; after that it’s automatic. Click the floating head any time to mute.'}
            </p>
          </Card>
        )}

        <LockSettings />

        {aiOn !== false && (
          <Card>
            <CardTitleEmber>Advanced</CardTitleEmber>
            <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <input type="checkbox" checked={dev} onChange={(e) => toggleDev(e.target.checked)} style={{ width: 'auto' }} />
              <span>Show developer tabs (Agent, Brain, Usage, Events) in the sidebar</span>
            </label>
            <p className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
              These are backend/debug views. Spidey is always available under OS ▸ ◆ Spidey.
              The routes stay reachable by URL even when hidden.
            </p>
          </Card>
        )}
      </div>

      <DataBackup />

      <EmailTemplates />
    </section>
  );
}
