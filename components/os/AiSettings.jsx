'use client';

// Settings > AI — pick what runs the assistant, or turn it off entirely.
//
// This card is deliberately NOT hidden in lite mode, unlike every other agent
// surface. Lite mode's promise is that you can install HQ with no AI and add
// one later; if the only control lived behind the agent UI, a lite install
// would have no way back in without editing a TOML file.
//
// It never installs anything — a package or a model is a several-hundred-
// megabyte download, and a click in a settings pane is the wrong place to
// start one. When a lane is missing a piece, the card names the one command
// that fetches it and stops there.
import { useEffect, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

/** Which lane the current config adds up to — the same reading the agent does. */
function currentLane(s) {
  if (!s || s.enabled === false) return 'none';
  if (s.fallback?.mode === 'force') return s.fallback.provider === 'ollama' ? 'ollama' : 'other';
  if (s.claude?.installed && (s.claude.login || s.claude.key)) return 'claude';
  if (s.fallback?.provider === 'ollama') return 'ollama';
  return s.fallback?.provider ? 'other' : 'none';
}

const LANES = [
  { id: 'none', label: 'Off' },
  { id: 'claude', label: 'Claude' },
  { id: 'ollama', label: 'Local (Ollama)' },
];

export default function AiSettings({ onMessage, onLaneChange }) {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    api.get('/os/llm').then(setS).catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    if (s) onLaneChange?.(s.enabled !== false);
  }, [s, onLaneChange]);

  async function choose(choice, model) {
    setBusy(true);
    try {
      const next = await api.post('/os/llm', { choice, model });
      setS(next);
      onMessage?.(choice === 'none' ? 'AI off — reload to hide it.' : 'Saved — reload to apply.');
    } catch (e) {
      onMessage?.(`Could not save — ${e.message}`);
    } finally {
      setBusy(false);
    }
  }

  if (err) {
    return (
      <Card>
        <CardTitleEmber>AI</CardTitleEmber>
        <p className="muted" style={{ fontSize: 12.5 }}>Couldn’t read the AI settings — {err}</p>
      </Card>
    );
  }

  const lane = currentLane(s);
  const models = s?.ollama?.models || [];

  return (
    <Card>
      <CardTitleEmber>AI</CardTitleEmber>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {LANES.map((l) => (
          <Button
            key={l.id}
            variant={lane === l.id ? 'default' : 'outline'}
            size="sm"
            disabled={busy || !s}
            onClick={() => choose(l.id)}
          >
            {l.label}
          </Button>
        ))}
      </div>

      {/* One paragraph, always about the lane that is actually selected, and
          always ending in something the reader can do. */}
      <p className="muted" style={{ fontSize: 12.5 }}>
        {!s && 'Loading…'}

        {s && lane === 'none' && (
          <>
            Lite mode: HQ runs with no AI at all. Everything else — calendar, classes, tasks,
            budget, habits, résumé, internships, the map — works exactly the same, and no model
            is ever contacted. Pick Claude or Local above to add one.
          </>
        )}

        {s && lane === 'claude' && (
          !s.claude.installed
            ? <>Claude needs one package on this machine. In the HQ folder, run <code>{s.claude.install_command}</code> (~250 MB, no model download), then reload.</>
            : (s.claude.login || s.claude.key)
              ? <>Ready — using {s.claude.login ? 'your Claude Code login' : 'ANTHROPIC_API_KEY'}. Nothing is downloaded and no model runs locally.</>
              : <>No Claude credentials found. Run <code>claude</code> once and log in, or add <code>ANTHROPIC_API_KEY</code> to <code>.env</code> in the HQ folder.</>
        )}

        {s && lane === 'ollama' && (
          s.ollama?.running
            ? <>Running locally at <code>{s.ollama.url}</code> — nothing leaves this machine.{s.fallback.model ? <> Using <strong>{s.fallback.model}</strong>.</> : null}</>
            : <>Ollama isn’t answering at <code>{s.ollama?.url || 'http://127.0.0.1:11434'}</code>. Start it, or run <code>{s.install_model_command}</code> in the HQ folder to install it and pull a model (~5 GB).</>
        )}

        {s && lane === 'other' && (
          <>
            Using <strong>{s.fallback.provider}</strong>
            {s.fallback.model ? <> · {s.fallback.model}</> : null}
            {s.fallback.needs_key ? <> — but <code>{s.fallback.key_env}</code> is not set in <code>.env</code>.</> : <> — configured in <code>config/os.toml</code>.</>}
            {' '}Run <code>npm run os:setup</code> to change it.
          </>
        )}
      </p>

      {/* Only when there is a real choice to make: more than one pulled model. */}
      {s && lane === 'ollama' && models.length > 1 && (
        <label className="field" style={{ marginTop: 10 }}>
          <span>Model</span>
          <select
            value={s.fallback.model || ''}
            disabled={busy}
            onChange={(e) => choose('ollama', e.target.value)}
          >
            {!models.includes(s.fallback.model) && s.fallback.model && (
              <option value={s.fallback.model}>{s.fallback.model} (not pulled)</option>
            )}
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      )}

      <p className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>
        Reload the page after changing this.
      </p>
    </Card>
  );
}
