'use client';

// First-run setup wizard. Shown (via the shell redirect in app/(app)/layout.jsx)
// until `setup_complete` is saved; everything it writes goes through
// /api/os/setup, which reuses the same allow-listed settings + config paths the
// normal Settings UIs use. Skippable at every step — HQ works with defaults.
import { useEffect, useRef, useState } from 'react';
import Embers from '@/components/Embers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

const STEPS = ['welcome', 'profile', 'sample', 'jarvis', 'face', 'voice', 'done'];

export default function Setup() {
  const [step, setStep] = useState('welcome');
  const [st, setSt] = useState(null); // last /api/setup status payload
  const [name, setName] = useState('');
  const [loc, setLoc] = useState('');
  const [unit, setUnit] = useState('f');
  const [seedChoice, setSeedChoice] = useState(null); // 'yes' | 'no'
  const [jarvisMode, setJarvisMode] = useState(null); // 'subscription' | 'api' | 'skip'
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pollRef = useRef(null);

  useEffect(() => {
    api.get('/os/setup').then((s) => {
      setSt(s);
      if (s.complete) window.location.replace('/');
      setName(s.user_name === 'there' ? '' : s.user_name || '');
      setLoc(s.weather_location || '');
      setUnit(s.weather_unit || 'f');
    }).catch(() => {});
    return () => clearInterval(pollRef.current);
  }, []);

  // While the voice-model download or the local-model (Ollama) pull runs,
  // poll for progress.
  useEffect(() => {
    const active = st?.models?.running || st?.ollama?.pulling;
    if (active && !pollRef.current) {
      pollRef.current = setInterval(() => {
        api.get('/os/setup').then(setSt).catch(() => {});
      }, 1500);
    }
    if (st && !active && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, [st]);

  const go = (dir) => {
    setError('');
    const i = STEPS.indexOf(step);
    setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, i + dir))]);
  };

  async function act(bodyObj, then) {
    setBusy(true);
    setError('');
    try {
      const s = await api.post('/os/setup', bodyObj);
      setSt(s);
      if (then) then(s);
    } catch (e) {
      setError(String(e.message || e));
    }
    setBusy(false);
  }

  const saveProfile = () =>
    act({ action: 'profile', user_name: name, weather_location: loc, weather_unit: unit }, () => go(1));

  const chooseSeed = (yes) => {
    setSeedChoice(yes ? 'yes' : 'no');
    if (yes) act({ action: 'seed' }, () => go(1));
    else go(1);
  };

  const chooseJarvis = (mode) => {
    setJarvisMode(mode);
    if (mode === 'api') return; // wait for the key
    // 'local' stays on this step to show the model download it just kicked off.
    act({ action: 'jarvis', mode }, () => (mode === 'skip' ? setStep('done') : mode !== 'local' && go(1)));
  };

  const submitKey = () => act({ action: 'jarvis', mode: 'api', api_key: apiKey }, () => go(1));

  // Custom face model upload — multipart, so it goes around the JSON api helper.
  async function uploadFace(file) {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.append('model', file);
      const res = await fetch('/api/os/setup/face', { method: 'POST', body: form });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || `${res.status} upload failed`);
      const s = await api.get('/os/setup');
      setSt(s);
    } catch (e) {
      setError(String(e.message || e));
    }
    setBusy(false);
  }

  const finish = () => act({ action: 'complete' }, () => window.location.replace('/'));

  const dlDone = st?.models?.present;
  const dlRunning = st?.models?.running;

  return (
    <div className="setup-shell">
      <Embers />
      <div className="setup-card panel">
        {step === 'welcome' && (
          <>
            <div className="setup-flame">🔥</div>
            <h1 className="page-title">Welcome to HQ</h1>
            <p className="setup-sub">
              Your local-first life manager — classes, calendar, budget, tasks, habits,
              people, maps, and an optional voice agent. Everything lives in one SQLite
              file on this machine. No cloud, no accounts, no telemetry.
            </p>
            <p className="setup-sub dim">
              This takes about a minute, every step is skippable, and you can change
              all of it later in Settings.
            </p>
            <div className="setup-actions">
              <Button onClick={() => go(1)}>Get started</Button>
            </div>
          </>
        )}

        {step === 'profile' && (
          <>
            <h1 className="page-title">About you</h1>
            <label className="setup-label">Your name — used in greetings and email templates</label>
            <Input placeholder="e.g. Sam" value={name} onChange={(e) => setName(e.target.value)} />
            <label className="setup-label">
              Weather location — a city like “Springfield, IL”. Leave blank to use your
              browser's location instead (asked only when the Today page is open).
            </label>
            <Input placeholder="City, ST (optional)" value={loc} onChange={(e) => setLoc(e.target.value)} />
            <label className="setup-label">Temperature unit</label>
            <div className="setup-row">
              <Button variant={unit === 'f' ? 'default' : 'outline'} onClick={() => setUnit('f')}>°F</Button>
              <Button variant={unit === 'c' ? 'default' : 'outline'} onClick={() => setUnit('c')}>°C</Button>
            </div>
            <div className="setup-actions">
              <Button variant="ghost" onClick={() => go(1)}>Skip</Button>
              <Button disabled={busy} onClick={saveProfile}>Continue</Button>
            </div>
          </>
        )}

        {step === 'sample' && (
          <>
            <h1 className="page-title">Sample data</h1>
            <p className="setup-sub">
              Load a term of fictional classes, tasks, habits, and budget entries so the
              dashboard isn't empty while you explore? You can wipe it any time with
              <code> npm run reset</code>.
            </p>
            <div className="setup-actions">
              <Button variant="ghost" disabled={busy} onClick={() => chooseSeed(false)}>Start empty</Button>
              <Button disabled={busy} onClick={() => chooseSeed(true)}>Load sample data</Button>
            </div>
          </>
        )}

        {step === 'jarvis' && (
          <>
            <h1 className="page-title">Jarvis — the voice agent</h1>
            <p className="setup-sub">
              Jarvis is HQ's optional AI agent (chat + voice): it can manage your
              calendar, tasks, budget and more. Run it on Anthropic's Claude (the
              one cloud service HQ can talk to), or on a free local model so it
              never leaves your machine — or skip it entirely.
            </p>
            {jarvisMode !== 'api' && jarvisMode !== 'local' && (
              <div className="setup-choices">
                <button className="setup-choice" onClick={() => chooseJarvis('subscription')}>
                  <strong>Use my Claude subscription</strong>
                  <span>
                    Rides your Claude Code login (Pro/Max). Run <code>claude</code> once in a
                    terminal and sign in — no API key needed.
                    {st?.jarvis?.configured && st?.jarvis?.billing === 'subscription' && (
                      <em className="ok"> ✓ login detected</em>
                    )}
                  </span>
                </button>
                <button className="setup-choice" onClick={() => chooseJarvis('api')}>
                  <strong>Use an Anthropic API key</strong>
                  <span>Pay-as-you-go billing with a key from console.anthropic.com.</span>
                </button>
                <button className="setup-choice" onClick={() => chooseJarvis('local')}>
                  <strong>Use a free local model (Ollama)</strong>
                  <span>
                    No subscription, no account, nothing leaves your machine. Install
                    Ollama from ollama.com, then run <code>ollama pull granite4.1:8b</code> in
                    a terminal — Jarvis uses it automatically. (A Claude login, if you
                    ever add one, takes over seamlessly.)
                  </span>
                </button>
                <button className="setup-choice" onClick={() => chooseJarvis('skip')}>
                  <strong>Skip Jarvis</strong>
                  <span>Keep HQ fully offline. Enable it later in Jarvis ▸ Settings.</span>
                </button>
              </div>
            )}
            {jarvisMode === 'local' && (
              <>
                {!st?.ollama?.installed && (
                  <p className="setup-sub">
                    Ollama isn't installed yet. Grab it from <strong>ollama.com/download</strong>,
                    open it once, then press <em>Check again</em> — the right model for this
                    machine (<code>{st?.ollama?.model}</code>) downloads automatically. Or
                    continue now and set it up later; Jarvis will explain what's missing.
                  </p>
                )}
                {st?.ollama?.installed && (st?.ollama?.model_present || st?.ollama?.pulled) && (
                  <p className="setup-sub ok">
                    ✓ Local model <code>{st?.ollama?.model}</code> is ready — Jarvis uses it
                    whenever a Claude login isn't present.
                  </p>
                )}
                {st?.ollama?.installed && st?.ollama?.pulling && (
                  <>
                    <p className="setup-sub">
                      Downloading <code>{st?.ollama?.model}</code> — sized to this machine's
                      memory. It runs in the background; you can keep going.
                    </p>
                    <div className="setup-log">
                      {(st?.ollama?.log || []).map((l, i) => <div key={i}>{l}</div>)}
                    </div>
                  </>
                )}
                {st?.ollama?.pull_error && <p className="setup-error">{st.ollama.pull_error}</p>}
                <div className="setup-actions">
                  <Button variant="ghost" onClick={() => setJarvisMode(null)}>Back</Button>
                  {!st?.ollama?.installed && (
                    <Button variant="ghost" disabled={busy} onClick={() => chooseJarvis('local')}>Check again</Button>
                  )}
                  <Button disabled={busy} onClick={() => go(1)}>Continue</Button>
                </div>
              </>
            )}
            {jarvisMode === 'api' && (
              <>
                <label className="setup-label">Anthropic API key (stored only in your local .env)</label>
                <Input
                  type="password"
                  placeholder="sk-ant-…"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <div className="setup-actions">
                  <Button variant="ghost" onClick={() => setJarvisMode(null)}>Back</Button>
                  <Button disabled={busy || !apiKey.trim()} onClick={submitKey}>Save key</Button>
                </div>
              </>
            )}
          </>
        )}

        {step === 'face' && (
          <>
            <h1 className="page-title">Jarvis's face</h1>
            <p className="setup-sub">
              Jarvis appears at <code>/jarvis</code> as a holographic 3D head that glows
              and animates while he speaks. A sculpted head is built in — or bring your
              own <code>.glb</code>, <code>.gltf</code>, or <code>.obj</code> model and
              it becomes the face. You can swap it any time by replacing the file in
              <code> frontend/public/models/</code>.
            </p>
            {st?.face?.custom ? (
              <p className="setup-sub ok">✓ Custom face installed ({st.face.file}) — Jarvis will wear it.</p>
            ) : (
              <label className="setup-choice setup-upload">
                <strong>Upload a 3D head model</strong>
                <span>.glb / .gltf / .obj, up to 200 MB. Tip: the free CC-BY “Alfred Head Stylized” on Sketchfab fits perfectly — see frontend/public/models/README.md.</span>
                <input
                  type="file"
                  accept=".glb,.gltf,.obj"
                  style={{ display: 'none' }}
                  onChange={(e) => uploadFace(e.target.files?.[0])}
                />
              </label>
            )}
            <div className="setup-actions">
              {st?.face?.custom && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try { await fetch('/api/os/setup/face', { method: 'DELETE' }); setSt(await api.get('/os/setup')); } catch {}
                    setBusy(false);
                  }}
                >
                  Remove — use the built-in face
                </Button>
              )}
              <Button disabled={busy} onClick={() => go(1)}>
                {st?.face?.custom ? 'Continue' : 'Keep the built-in face'}
              </Button>
            </div>
          </>
        )}

        {step === 'voice' && (
          <>
            <h1 className="page-title">Voice</h1>
            <p className="setup-sub">
              Talking to Jarvis (wake word, speech-to-text, spoken replies) runs fully
              on-device, but needs a one-time model download (~600&nbsp;MB from the
              sherpa-onnx releases + Kokoro TTS). You can also do this later with
              <code> npm run os:models</code>.
            </p>
            {dlRunning && (
              <div className="setup-log">
                {(st?.models?.log || []).map((l, i) => <div key={i}>{l}</div>)}
              </div>
            )}
            {dlDone && <p className="setup-sub ok">✓ Voice models ready — voice turns on at next launch.</p>}
            {st?.models?.error && <p className="setup-error">{st.models.error}</p>}
            <div className="setup-actions">
              {!dlDone && (
                <Button variant="ghost" disabled={dlRunning} onClick={() => go(1)}>Skip — text chat only</Button>
              )}
              {!dlDone && !dlRunning && (
                <Button onClick={() => act({ action: 'models' })}>Download voice models</Button>
              )}
              {dlDone && (
                <Button disabled={busy} onClick={() => act({ action: 'voice', enabled: true }, () => go(1))}>
                  Continue
                </Button>
              )}
            </div>
          </>
        )}

        {step === 'done' && (
          <>
            <div className="setup-flame">🔥</div>
            <h1 className="page-title">You're all set{name ? `, ${name}` : ''}</h1>
            <p className="setup-sub">
              {jarvisMode === 'skip'
                ? 'HQ is ready and fully offline.'
                : 'HQ is ready. If you enabled voice, it comes online the next time the app launches.'}
              {' '}Everything you chose lives in Settings and Jarvis ▸ Settings if you
              change your mind.
            </p>
            <div className="setup-actions">
              <Button disabled={busy} onClick={finish}>Enter HQ</Button>
            </div>
          </>
        )}

        {error && <p className="setup-error">{error}</p>}
        <div className="setup-dots">
          {STEPS.map((s) => (
            <span key={s} className={'dot' + (s === step ? ' on' : '')} />
          ))}
        </div>
      </div>
    </div>
  );
}
