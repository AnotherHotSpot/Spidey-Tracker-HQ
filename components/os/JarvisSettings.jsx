'use client';

import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { api } from '@/lib/api';
import { useProtocols } from './useProtocols';

// Spidey Settings — the persona dials, voice behavior, and what he can reach,
// all in one place. Switches/sliders write config/os.toml and take effect on his
// next turn (the gates + prompt read config fresh — no restart). Arming the
// shell needs a confirm; every change is recorded in /os/events.

function Switch({ checked, disabled, danger, onChange }) {
  return (
    <label className={'switch' + (danger ? ' danger' : '')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="track"><span className="knob" /></span>
    </label>
  );
}

function Row({ name, desc, disabled, children }) {
  return (
    <div className={'jset-row' + (disabled ? ' disabled' : '')}>
      <span className="txt">
        <div className="name">{name}</div>
        {desc && <div className="desc">{desc}</div>}
      </span>
      {children}
    </div>
  );
}

const WIT_LABEL = (v) => (v <= 15 ? 'Dry & factual' : v <= 45 ? 'Mostly straight' : v <= 75 ? 'Dry wit' : 'Witty & playful');
const DEPTH_LABEL = (v) => (v <= 15 ? 'Terse' : v <= 45 ? 'Concise' : v <= 75 ? 'Balanced' : 'In-depth');
const shortModel = (m) => (!m ? '' : /opus/i.test(m) ? 'Opus' : /sonnet/i.test(m) ? 'Sonnet' : /haiku/i.test(m) ? 'Haiku' : m);

function Slider({ name, value, valueLabel, ends, disabled, onInput }) {
  return (
    <div className="jset-slider">
      <div className="jset-slider-head">
        <span className="name">{name}</span>
        <span className="val">{valueLabel}</span>
      </div>
      <input
        type="range" className="slider" min={0} max={100} value={value} disabled={disabled}
        style={{ '--pct': value + '%' }}
        onChange={(e) => onInput(Number(e.target.value))}
      />
      <div className="ends"><span>{ends[0]}</span><span>{ends[1]}</span></div>
    </div>
  );
}

export default function JarvisSettings() {
  const [cfg, setCfg] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [armExec, setArmExec] = useState(false);
  const [style, setStyle] = useState({ wit: 50, depth: 50 }); // local mirror for snappy dragging
  const slideTimer = useRef({});
  const { protocols, toggle: toggleProtocol } = useProtocols();
  const [pmsg, setPmsg] = useState(null);

  async function flipProtocol(name, active) {
    setPmsg(null);
    try { await toggleProtocol(name, active); }
    catch (e) { setPmsg('Could not change that protocol — ' + e.message); }
  }

  // Apply a config payload; tolerate an older backend that lacks `style`.
  const apply = (c) => { setCfg(c); setStyle(c.style || { wit: 50, depth: 50 }); };

  function load() {
    setErr(null);
    api.get('/os/config').then(apply).catch((e) => setErr(e.message));
  }
  useEffect(load, []);

  async function setKey(path, value, confirm) {
    setBusy(true); setMsg(null);
    try {
      apply(await api.patch('/os/config', { path, value, confirm }));
      setMsg('Saved.');
    } catch (e) {
      setMsg(/confirmation/i.test(e.message) ? 'Confirmation needed to arm that.' : 'Could not save — ' + e.message);
      api.get('/os/config').then(apply).catch(() => {});
    } finally { setBusy(false); }
  }

  // Sliders: update the local value instantly, PATCH once dragging settles.
  function slide(path, key, value) {
    setStyle((s) => ({ ...s, [key]: value }));
    clearTimeout(slideTimer.current[key]);
    slideTimer.current[key] = setTimeout(() => setKey(path, value), 250);
  }

  if (err) {
    const stale = /\b404\b/.test(err);
    return (
      <section>
        <div className="page-head"><h1 className="page-title">Spidey Settings</h1></div>
        <div className="jset-card">
          {stale ? (
            <>
              <p style={{ marginTop: 0 }}>
                <strong>This needs a restart of HQ.</strong> These controls talk to an API route
                (<code>/api/os/config</code>) your <em>running</em> server doesn’t have yet — it was
                started before this feature landed.
              </p>
              <p className="jset-intro" style={{ margin: 0 }}>
                Stop HQ and start it again, then reload — everything will light up. Nothing is wrong with your config.
              </p>
            </>
          ) : (
            <p style={{ margin: 0 }}>Couldn’t load the settings: {err}</p>
          )}
          <div className="form-actions" style={{ marginTop: 12 }}>
            <span className="spacer" /><Button variant="secondary" onClick={load}>Retry</Button>
          </div>
        </div>
      </section>
    );
  }
  if (!cfg) return <Card className="text-muted-foreground">Loading…</Card>;

  const roots = cfg.system.root_dirs?.length ? cfg.system.root_dirs.join(', ') : 'your home folder';

  return (
    <section>
      <div className="page-head">
        <h1 className="page-title">Spidey Settings</h1>
        {msg && <Badge>{msg}</Badge>}
      </div>
      <p className="jset-intro">
        Tune how Spidey behaves and what he can reach. Changes save to <code>config/os.toml</code> and take
        effect on his next turn — no restart. Every change is recorded in <code>/os/events</code>.
      </p>

      <div className="jset-grid">
        {/* Persona */}
        <div className="jset-card">
          <h2>◆ Persona</h2>
          <Slider
            name="Wit" value={style.wit} valueLabel={`${WIT_LABEL(style.wit)} · ${style.wit}`}
            ends={['Straight', 'Playful']} disabled={busy}
            onInput={(v) => slide('agent.wit', 'wit', v)}
          />
          <div style={{ height: 10 }} />
          <Slider
            name="Depth" value={style.depth} valueLabel={`${DEPTH_LABEL(style.depth)} · ${style.depth}`}
            ends={['Just the answer', 'Full detail']} disabled={busy}
            onInput={(v) => slide('agent.depth', 'depth', v)}
          />
          <p className="desc" style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 14 }}>
            Wit dials his humor and personality; depth dials how thorough he is. Spoken replies stay brief
            regardless, so depth mostly shapes typed answers.
          </p>
        </div>

        {/* Voice & conversation */}
        <div className="jset-card">
          <h2>◆ Voice &amp; conversation</h2>
          <Row
            name="Conversation mode"
            desc={`Warmer replies, and the mic stays open for follow-ups so you needn’t repeat the wake word — capped at a few turns per wake, then it returns to standby. OFF is the safe default: he answers only after “${cfg.voice.wake_word || 'hey spidey'}” (or just “Spidey”), so nearby conversation or a playing video can never be taken as a command.`}
          >
            <Switch checked={cfg.voice.conversation_mode} disabled={busy}
              onChange={(v) => setKey('voice.conversation_mode', v)} />
          </Row>
          <Row name="Voice pipeline" desc={cfg.voice.enabled
            ? `On · wake word “${cfg.voice.wake_word}”. (Enable/disable & voice pick are in os.toml — they load at boot, so they need a restart.)`
            : 'Off in os.toml — enable it there and restart to use voice.'}>
            <Badge variant={cfg.voice.enabled ? 'ok' : 'muted'}>{cfg.voice.enabled ? 'ON' : 'off'}</Badge>
          </Row>
        </div>

        {/* Protocols */}
        <div className="jset-card">
          <h2>◆ Protocols</h2>
          <p className="desc" style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 12px' }}>
            Voice-activated modes — say “Activate <em>&lt;name&gt;</em> Protocol”. The three below can also be
            toggled here.{pmsg && <><br /><span style={{ color: 'var(--danger)' }}>{pmsg}</span></>}
          </p>
          <Row name="Build Mode Protocol"
            desc={`Heavy building work runs on ${shortModel(cfg.build_model) || 'Opus'}; everyday chat stays on the faster ${shortModel(cfg.model) || 'Sonnet'}. Say “Activate Build Protocol” or flip it here.`}>
            <Switch checked={!!protocols?.build?.active} onChange={(v) => flipProtocol('build', v)} />
          </Row>
          <Row name="Content Protocol"
            desc="Masks the data shown on screen (names, emails, amounts, notes…) so screenshots and streams never leak the real thing. Display only — your data is untouched.">
            <Switch checked={!!protocols?.content?.active} onChange={(v) => flipProtocol('content', v)} />
          </Row>
          <Row name="All Ears Protocol"
            desc="Keeps the mic open continuously — talk to Spidey without saying the wake word or clicking, until you deactivate it.">
            <Switch checked={!!protocols?.all_ears?.active} onChange={(v) => flipProtocol('all_ears', v)} />
          </Row>
          <Row name="Study Mode Protocol"
            desc={protocols?.study?.active
              ? `Running · ${Math.ceil((protocols.study.remaining_ms || 0) / 60000)} min left of ${protocols.study.minutes}.`
              : `A visible countdown to keep a study session honest (${protocols?.study?.minutes || 60} min).`}>
            <Switch checked={!!protocols?.study?.active} onChange={(v) => flipProtocol('study', v)} />
          </Row>
          <Row name="Deadman Protocol" disabled
            desc={protocols?.deadman?.available
              ? '⚠ ARMED IN CONFIG. Voice-only: say “Activate Deadman Protocol”, then “Confirm Deadman”, to permanently erase HQ. No button or API can trigger it — by design.'
              : 'Disabled. A voice-only self-destruct; enable it in config/os.toml ([protocols.deadman]) to arm it. Never triggerable from this screen or the API.'}>
            <Badge variant={protocols?.deadman?.available ? 'default' : 'muted'}>
              {protocols?.deadman?.available ? 'VOICE-ONLY' : 'off'}
            </Badge>
          </Row>
        </div>

        {/* Web & research */}
        <div className="jset-card">
          <h2>◆ Web &amp; research</h2>
          <Row name="Web research (the Scout)"
            desc={`Look things up online through the quarantined Scout, which returns only validated facts. Cap ${cfg.web.max_uses_per_turn} fetches/turn.`}>
            <Switch checked={cfg.web.enabled} disabled={busy} onChange={(v) => setKey('agent.web.enabled', v)} />
          </Row>
          <Row name="Sandbox the Scout process"
            desc="Runs the web-facing process under Node’s Permission Model so a hostile page can’t read your files or spawn anything. Recommended.">
            <Switch checked={cfg.scout.os_sandbox} disabled={busy} onChange={(v) => setKey('agent.scout.os_sandbox', v)} />
          </Row>
        </div>

        {/* Files & system */}
        <div className="jset-card">
          <h2>◆ Files &amp; system</h2>
          <Row name="System access (read your files)"
            desc={`Read files, list folders, system info — confined to ${roots}. Reads need no prompt; the rest asks first.`}>
            <Switch checked={cfg.system.enabled} disabled={busy} onChange={(v) => setKey('agent.system.enabled', v)} />
          </Row>
          <Row name="Allow writing & moving files" disabled={!cfg.system.enabled}
            desc="Create, overwrite (keeps a .hqbak backup), and move files. Every write shows a diff and asks first. No delete.">
            <Switch checked={cfg.system.allow_write} disabled={busy || !cfg.system.enabled}
              onChange={(v) => setKey('agent.system.allow_write', v)} />
          </Row>
          <Row name="Allow running commands (the shell)" disabled={!cfg.system.enabled}
            desc="run_command + opening apps — real arbitrary code execution. Every command asks first and only in a clean (no-web) chat.">
            <Switch checked={cfg.system.allow_exec} disabled={busy || !cfg.system.enabled} danger
              onChange={(v) => { if (v) setArmExec(true); else setKey('agent.system.allow_exec', false); }} />
          </Row>
          {armExec && (
            <div className="jset-card" style={{ marginTop: 10, borderColor: 'var(--warn)' }}>
              <p style={{ margin: '0 0 10px' }}>
                <strong>⚠ Arm command execution?</strong> Spidey will be able to run shell commands on your
                machine. He still asks before each one, and it stays blocked in any chat that has touched the
                web — but this is genuine arbitrary code execution.
              </p>
              <div className="form-actions">
                <Button variant="secondary" onClick={() => setArmExec(false)} disabled={busy}>Cancel</Button>
                <span className="spacer" />
                <Button disabled={busy}
                  onClick={async () => { await setKey('agent.system.allow_exec', true, true); setArmExec(false); }}>
                  Arm it
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Context */}
        <div className="jset-card">
          <h2>◆ Context</h2>
          <div className="jset-ctx">
            <div>Model: <strong>{cfg.model}</strong>{cfg.build_model && <> · Build: <strong>{cfg.build_model}</strong></>}</div>
            <div>Vault: <strong>{cfg.vault ? 'configured' : 'not configured'}</strong></div>
            <div>Files confined to: <strong>{roots}</strong></div>
          </div>
        </div>
      </div>
    </section>
  );
}
