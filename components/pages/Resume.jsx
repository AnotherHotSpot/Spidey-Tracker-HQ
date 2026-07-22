'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import Modal from '@/components/Modal';
import { useProtocols } from '@/components/os/useProtocols';
import './resume.css';

// Résumé editor — multiple versions (a master plus job-tailored variants you
// duplicate and tweak), edited on the left with a live printable preview on the
// right. "Print / Save as PDF" prints ONLY the preview (see resume.css @media
// print), so there's no export dependency: the browser makes the PDF.
//
// Saving: structural changes (add/delete/reorder) POST immediately and the
// response replaces state; text fields save on BLUR. Every mutation returns the
// full document, so state can never drift from the server.
//
// While the Content Protocol is active the API masks reads and refuses writes
// (a form full of masked values must never be saved over the real thing), so the
// page goes read-only and says why.
//
// NOTE: naming uses an in-app <Modal>, never window.prompt() — prompt() THROWS
// ("prompt() is not supported") in Electron and in embedded webviews, which made
// every New/Duplicate/Rename button silently do nothing. Don't reintroduce it.

const lines = (arr) => (arr || []).join('\n');
const toBullets = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean);
const dateRange = (e) => [e.start_date, e.current ? 'Present' : e.end_date].filter(Boolean).join(' – ');

export default function Resume() {
  const [list, setList] = useState([]);
  const [id, setId] = useState(null);
  const [doc, setDoc] = useState(null);
  const [err, setErr] = useState(null);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState(null);   // { kind: 'new'|'duplicate'|'rename' }
  const [importing, setImporting] = useState(false);
  const { protocols } = useProtocols();
  const masked = !!protocols?.content?.active;
  const idRef = useRef(null);
  const sectionRef = useRef(null);
  const headRef = useRef(null);

  // The action bar and the preview are sticky, and what they must clear is the
  // app's own sticky topbar (plus the Content banner when it's up). Measuring
  // those beats hard-coding: the topbar height depends on its controls, and the
  // action bar wraps to two rows on a narrow window. Both feed CSS vars that
  // resume.css positions against, so the bar can never overlap or leave a gap.
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const topbar = document.querySelector('.topbar');
    const measure = () => {
      const banner = document.querySelector('.protocol-banner')?.getBoundingClientRect().height || 0;
      const top = topbar?.getBoundingClientRect().height || 0;
      el.style.setProperty('--stick-top', `${Math.round(banner + top)}px`);
      el.style.setProperty('--rbar-h', `${Math.round(headRef.current?.getBoundingClientRect().height || 0)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (topbar) ro.observe(topbar);
    if (headRef.current) ro.observe(headRef.current);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [doc, masked]);

  const loadList = useCallback(async () => {
    const rows = await api.get('/resume');
    setList(rows);
    return rows;
  }, []);

  // Initial load: pick the master (or the first), else offer to create one.
  useEffect(() => {
    loadList().then((rows) => {
      if (!rows.length) { setDoc(null); setId(null); return; }
      const pick = rows.find((r) => r.is_master) || rows[0];
      setId(pick.id);
    }).catch((e) => setErr(e.message));
  }, [loadList]);

  // `masked` is a dep on purpose: flipping the Content Protocol changes what the
  // server returns, so the document must be re-fetched to actually show (or stop
  // showing) the mask. ProtocolBar also reloads globally on a toggle; this keeps
  // the page correct on its own.
  useEffect(() => {
    if (!id) return;
    idRef.current = id;
    api.get(`/resume/${id}`).then(setDoc).catch((e) => setErr(e.message));
  }, [id, masked]);

  // Every mutation returns the whole document — swap it in wholesale.
  async function mutate(fn) {
    if (masked) return;
    setSaving(true); setErr(null);
    try { setDoc(await fn()); }
    catch (e) { setErr(e.message); if (idRef.current) api.get(`/resume/${idRef.current}`).then(setDoc).catch(() => {}); }
    finally { setSaving(false); }
  }

  const saveContact = (patch) => mutate(() => api.put(`/resume/${id}`, patch));
  const saveSection = (sid, patch) => mutate(() => api.put(`/resume/sections/${sid}`, patch));
  const saveEntry = (eid, patch) => mutate(() => api.put(`/resume/entries/${eid}`, patch));

  // One handler for all three naming flows — the Modal supplies the label.
  async function submitDialog(label) {
    const name = label.trim();
    if (!name) return;
    const kind = dialog.kind;
    setDialog(null); setErr(null);
    try {
      if (kind === 'new') {
        const d = await api.post('/resume', { label: name });
        await loadList(); setId(d.id); setDoc(d);
      } else if (kind === 'duplicate') {
        const d = await api.post(`/resume/${id}/duplicate`, { label: name });
        await loadList(); setId(d.id); setDoc(d);
      } else if (kind === 'rename') {
        await saveContact({ label: name });
        await loadList();
      }
    } catch (e) { setErr(e.message); }
  }

  // Import an existing résumé (file or pasted text) → a new version.
  async function runImport({ file, text, label }) {
    setImporting(true); setErr(null);
    try {
      let body = { label };
      if (file) {
        if (/\.json$/i.test(file.name)) body.json = JSON.parse(await file.text());
        else if (/\.(txt|md|markdown)$/i.test(file.name)) body.text = await file.text();
        else {
          // Binary (pdf/docx) → base64. readAsDataURL avoids blowing the stack
          // the way btoa(String.fromCharCode(...bytes)) does on real files.
          const dataUrl = await new Promise((res, rej) => {
            const r = new FileReader();
            r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read that file.'));
            r.readAsDataURL(file);
          });
          body.filename = file.name;
          body.data = String(dataUrl).split(',')[1];
        }
      } else {
        body.text = text;
      }
      const out = await api.post('/resume/import', body);
      await loadList();
      setId(out.resume.id); setDoc(out.resume);
      setImporting(false);
      if (out.warning) setErr(out.warning);
      return out;
    } catch (e) {
      setImporting(false);
      setErr(e.message);
      throw e;
    }
  }

  async function remove() {
    if (!confirm(`Delete “${doc.label}”? This cannot be undone.`)) return;
    await api.del(`/resume/${id}`);
    const rows = await loadList();
    const next = rows[0];
    setId(next?.id ?? null);
    setDoc(next ? await api.get(`/resume/${next.id}`) : null);
  }
  async function makeMaster() {
    setDoc(await api.post(`/resume/${id}/master`, {}));
    await loadList();
  }

  // Reorder by sending the whole new order (drag-and-drop can reuse this).
  const moveSection = (idx, dir) => {
    const ids = doc.sections.map((s) => s.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    mutate(() => api.post(`/resume/${id}/sections/reorder`, { ids }));
  };
  const moveEntry = (sec, idx, dir) => {
    const ids = sec.entries.map((e) => e.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    mutate(() => api.post(`/resume/sections/${sec.id}/entries/reorder`, { ids }));
  };

  if (err && !doc) return <section><h1 className="page-title">Resume</h1><Card className="text-muted-foreground">{err}</Card></section>;

  if (!doc) {
    return (
      <section>
        <div className="page-head"><h1 className="page-title">Resume</h1></div>
        <Card className="text-muted-foreground">
          <p style={{ marginTop: 0 }}>
            No résumé yet. <strong>Upload the one you already have</strong> (PDF, DOCX, TXT or MD) and Jarvis
            will lay it out into sections you can edit — or start from a blank one. The first becomes your
            master; duplicate it per application.
          </p>
          <div className="form-actions" style={{ gap: 8 }}>
            <Button onClick={() => setDialog({ kind: 'import' })}>Upload my résumé</Button>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })}>Start blank</Button>
          </div>
          {err && <p style={{ color: 'var(--warn)', marginBottom: 0 }}>{err}</p>}
        </Card>
        {dialog?.kind === 'new' && (
          <NameDialog title="New résumé" label="Version name" initial="Master"
            onClose={() => setDialog(null)} onSubmit={submitDialog} />
        )}
        {dialog?.kind === 'import' && (
          <ImportDialog busy={importing} onClose={() => setDialog(null)} onImport={runImport} />
        )}
      </section>
    );
  }

  const dialogs = (
    <>
      {dialog?.kind === 'new' && (
        <NameDialog title="New résumé" label="Version name" initial="Master"
          onClose={() => setDialog(null)} onSubmit={submitDialog} />
      )}
      {dialog?.kind === 'duplicate' && (
        <NameDialog title="Duplicate résumé" label="Name for the copy" initial={`${doc.label} (copy)`}
          hint="A copy is independent — tailor it for one application without touching the original."
          onClose={() => setDialog(null)} onSubmit={submitDialog} />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog title="Rename résumé" label="Version name" initial={doc.label}
          onClose={() => setDialog(null)} onSubmit={submitDialog} />
      )}
      {dialog?.kind === 'import' && (
        <ImportDialog busy={importing} onClose={() => setDialog(null)} onImport={runImport} />
      )}
    </>
  );

  return (
    <section className="resume-page" ref={sectionRef}>
      {dialogs}
      <div className="page-head no-print" ref={headRef}>
        <h1 className="page-title">Resume</h1>
        <Select value={String(id)} onValueChange={(v) => setId(Number(v))}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            {list.map((r) => <SelectItem key={r.id} value={String(r.id)}>{r.label}{r.is_master ? ' ★' : ''}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="resume-actions">
          <Button variant="secondary" onClick={() => setDialog({ kind: 'import' })} title="Import a PDF/DOCX/TXT résumé as a new version">Upload</Button>
          <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })}>New</Button>
          <Button variant="secondary" onClick={() => setDialog({ kind: 'duplicate' })}>Duplicate</Button>
          <Button variant="secondary" onClick={() => setDialog({ kind: 'rename' })}>Rename</Button>
          {!doc.is_master && <Button variant="secondary" onClick={makeMaster} title="Jarvis edits the master by default">Set master</Button>}
          <Button variant="secondary" onClick={remove}>Delete</Button>
          <Button onClick={() => window.print()}>Print / Save as PDF</Button>
        </div>
        {saving && <Badge variant="muted">saving…</Badge>}
        {err && <Badge>{err}</Badge>}
      </div>

      {masked && (
        <Card className="text-muted-foreground no-print resume-masked">
          <strong>Content Protocol is on</strong> — this résumé is showing masked stand-in data and editing is
          disabled, so fake values can’t be saved over your real ones. Turn Content off to edit.
        </Card>
      )}

      <div className="resume-split">
        {/* ---------------- editor ---------------- */}
        <div className="resume-editor no-print">
          <Card>
            <h2 className="resume-h2">Header</h2>
            <div className="resume-grid">
              <Field label="Full name" value={doc.full_name} disabled={masked} onSave={(v) => saveContact({ full_name: v })} />
              <Field label="Headline" value={doc.headline} disabled={masked} onSave={(v) => saveContact({ headline: v })} placeholder="CS student · security research" />
              <Field label="Email" value={doc.email} disabled={masked} onSave={(v) => saveContact({ email: v })} />
              <Field label="Phone" value={doc.phone} disabled={masked} onSave={(v) => saveContact({ phone: v })} />
              <Field label="Location" value={doc.location} disabled={masked} onSave={(v) => saveContact({ location: v })} />
            </div>
            <LinksEditor links={doc.links} disabled={masked} onSave={(links) => saveContact({ links })} />
          </Card>

          {doc.sections.map((s, i) => (
            <Card key={s.id}>
              <div className="resume-sec-head">
                <input
                  className="resume-sec-title" defaultValue={s.title} disabled={masked}
                  onBlur={(e) => e.target.value !== s.title && saveSection(s.id, { title: e.target.value })}
                />
                <div className="resume-sec-btns">
                  <button className="ibtn" disabled={masked || i === 0} onClick={() => moveSection(i, -1)} title="Move up">↑</button>
                  <button className="ibtn" disabled={masked || i === doc.sections.length - 1} onClick={() => moveSection(i, 1)} title="Move down">↓</button>
                  <button className="ibtn danger" disabled={masked}
                    onClick={() => confirm(`Delete the “${s.title}” section and everything in it?`) && mutate(() => api.del(`/resume/sections/${s.id}`))}
                    title="Delete section">✕</button>
                </div>
              </div>

              {s.kind === 'text' ? (
                <textarea
                  className="resume-body" rows={4} defaultValue={s.body || ''} disabled={masked}
                  placeholder="A few lines about who you are and what you're after."
                  onBlur={(e) => e.target.value !== (s.body || '') && saveSection(s.id, { body: e.target.value })}
                />
              ) : (
                <>
                  {s.entries.map((e, j) => (
                    <EntryEditor
                      key={e.id} entry={e} disabled={masked}
                      first={j === 0} last={j === s.entries.length - 1}
                      onMove={(d) => moveEntry(s, j, d)}
                      onSave={(patch) => saveEntry(e.id, patch)}
                      onDelete={() => confirm('Delete this entry?') && mutate(() => api.del(`/resume/entries/${e.id}`))}
                    />
                  ))}
                  <Button variant="secondary" disabled={masked}
                    onClick={() => mutate(() => api.post(`/resume/sections/${s.id}/entries`, { title: 'New entry' }))}>
                    + Add to {s.title}
                  </Button>
                </>
              )}
            </Card>
          ))}

          <div className="resume-add-sec">
            <Button variant="secondary" disabled={masked} onClick={() => {
              const title = prompt('Section title (e.g. Awards, Certifications)');
              if (title?.trim()) mutate(() => api.post(`/resume/${id}/sections`, { title: title.trim(), kind: 'entries' }));
            }}>+ Section (list)</Button>
            <Button variant="secondary" disabled={masked} onClick={() => {
              const title = prompt('Section title (e.g. Summary, Objective)');
              if (title?.trim()) mutate(() => api.post(`/resume/${id}/sections`, { title: title.trim(), kind: 'text' }));
            }}>+ Section (prose)</Button>
          </div>
        </div>

        {/* ---------------- preview (the only thing that prints) ---------------- */}
        <div className="resume-preview-wrap">
          <article className="resume-preview" id="resume-print">
            <header className="rp-head">
              <h1>{doc.full_name || 'Your Name'}</h1>
              {doc.headline && <div className="rp-headline">{doc.headline}</div>}
              <div className="rp-contact">
                {[doc.email, doc.phone, doc.location].filter(Boolean).join(' · ')}
                {doc.links?.length > 0 && (
                  <> {[doc.email, doc.phone, doc.location].some(Boolean) && ' · '}
                    {doc.links.map((l, i) => (
                      <span key={i}>{i > 0 && ' · '}<a href={l.url}>{l.label || l.url}</a></span>
                    ))}
                  </>
                )}
              </div>
            </header>

            {doc.sections.map((s) => {
              const empty = s.kind === 'text' ? !s.body?.trim() : s.entries.length === 0;
              if (empty) return null; // don't print empty sections
              return (
                <section className="rp-sec" key={s.id}>
                  <h2>{s.title}</h2>
                  {s.kind === 'text' ? (
                    <p className="rp-body">{s.body}</p>
                  ) : (
                    s.entries.map((e) => (
                      <div className="rp-entry" key={e.id}>
                        <div className="rp-entry-head">
                          <span className="rp-title">
                            {e.title}
                            {e.organization && <span className="rp-org"> — {e.organization}</span>}
                          </span>
                          <span className="rp-dates">{dateRange(e)}</span>
                        </div>
                        {e.location && <div className="rp-loc">{e.location}</div>}
                        {e.bullets?.length > 0 && (
                          <ul className="rp-bullets">{e.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
                        )}
                      </div>
                    ))
                  )}
                </section>
              );
            })}
          </article>
        </div>
      </div>
    </section>
  );
}

// In-app replacement for window.prompt() (which throws in Electron/webviews).
function NameDialog({ title, label, initial, hint, onClose, onSubmit }) {
  const [v, setV] = useState(initial || '');
  const submit = (e) => { e.preventDefault(); if (v.trim()) onSubmit(v); };
  return (
    <Modal title={title} onClose={onClose} footer={
      <>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <span className="spacer" />
        <Button disabled={!v.trim()} onClick={submit}>Save</Button>
      </>
    }>
      <form onSubmit={submit}>
        <label className="resume-field">
          <span>{label}</span>
          {/* autoFocus so it behaves like the prompt it replaces */}
          <input autoFocus value={v} onChange={(e) => setV(e.target.value)} />
        </label>
        {hint && <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '10px 0 0' }}>{hint}</p>}
      </form>
    </Modal>
  );
}

// Upload an existing résumé (file or pasted text) → Claude lays it out.
function ImportDialog({ onClose, onImport, busy }) {
  const [file, setFile] = useState(null);
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState(null);
  const ready = !!file || text.trim().length > 40;

  async function go() {
    setError(null);
    try {
      await onImport({
        file, text: file ? undefined : text,
        label: label.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : 'Imported résumé'),
      });
      onClose();
    } catch (e) { setError(e.message); }
  }

  return (
    <Modal title="Upload your résumé" onClose={onClose} wide footer={
      <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <span className="spacer" />
        <Button onClick={go} disabled={!ready || busy}>
          {busy ? 'Reading it…' : 'Import'}
        </Button>
      </>
    }>
      <p style={{ marginTop: 0, color: 'var(--muted)', fontSize: 13 }}>
        Drop in the résumé you already have — <strong>PDF, DOCX, TXT, or MD</strong> — and Jarvis reads it and
        lays it out into sections and bullets you can edit. It becomes a new version; nothing existing is
        touched. Everything stays on this machine.
      </p>

      <label className="resume-field">
        <span>File</span>
        <Input type="file" accept=".pdf,.docx,.txt,.md,.markdown,.json" disabled={busy}
          onChange={(e) => { setFile(e.target.files?.[0] || null); setError(null); }} />
      </label>

      <div className="resume-import-or"><span>or paste the text</span></div>

      <label className="resume-field">
        <Textarea rows={7} value={text} disabled={busy || !!file}
          placeholder={file ? 'Using the file above — clear it to paste instead.' : 'Paste your résumé text here…'}
          onChange={(e) => setText(e.target.value)} />
      </label>

      <label className="resume-field" style={{ marginTop: 10 }}>
        <span>Name this version (optional)</span>
        <Input value={label} disabled={busy} placeholder="Master" onChange={(e) => setLabel(e.target.value)} />
      </label>

      {busy && <p style={{ color: 'var(--muted)', fontSize: 12.5 }}>Reading and laying it out — this takes a few seconds.</p>}
      {error && <p style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</p>}
      <p style={{ color: 'var(--muted)', fontSize: 11.5, marginBottom: 0 }}>
        Scanned/image-only PDFs have no text to read — paste the text instead. If the layout can’t be parsed,
        the full text lands in an “Imported” section so nothing is lost.
      </p>
    </Modal>
  );
}

// Text input that commits on blur (never mid-keystroke, so no debounce games).
function Field({ label, value, onSave, disabled, placeholder }) {
  return (
    <label className="resume-field">
      <span>{label}</span>
      <input
        defaultValue={value || ''} key={value || ''} disabled={disabled} placeholder={placeholder}
        onBlur={(e) => e.target.value !== (value || '') && onSave(e.target.value)}
      />
    </label>
  );
}

function EntryEditor({ entry: e, onSave, onDelete, onMove, disabled, first, last }) {
  return (
    <div className="resume-entry">
      <div className="resume-entry-top">
        <input className="resume-entry-title" defaultValue={e.title || ''} placeholder="Role / degree / project" disabled={disabled}
          onBlur={(v) => v.target.value !== (e.title || '') && onSave({ title: v.target.value })} />
        <div className="resume-sec-btns">
          <button className="ibtn" disabled={disabled || first} onClick={() => onMove(-1)} title="Move up">↑</button>
          <button className="ibtn" disabled={disabled || last} onClick={() => onMove(1)} title="Move down">↓</button>
          <button className="ibtn danger" disabled={disabled} onClick={onDelete} title="Delete entry">✕</button>
        </div>
      </div>
      <div className="resume-grid">
        <Field label="Organization" value={e.organization} disabled={disabled} onSave={(v) => onSave({ organization: v })} />
        <Field label="Location" value={e.location} disabled={disabled} onSave={(v) => onSave({ location: v })} />
        <Field label="Start" value={e.start_date} disabled={disabled} placeholder="Jun 2025" onSave={(v) => onSave({ start_date: v })} />
        <Field label="End" value={e.end_date} disabled={disabled || e.current} placeholder={e.current ? 'Present' : 'Aug 2025'} onSave={(v) => onSave({ end_date: v })} />
      </div>
      <label className="resume-check">
        <input type="checkbox" checked={!!e.current} disabled={disabled} onChange={(v) => onSave({ current: v.target.checked })} />
        <span>Current (shows “Present”)</span>
      </label>
      <label className="resume-field">
        <span>Bullets — one per line</span>
        <textarea rows={Math.max(2, (e.bullets?.length || 0) + 1)} defaultValue={lines(e.bullets)} key={lines(e.bullets)} disabled={disabled}
          placeholder="Built X that did Y, cutting Z by 40%"
          onBlur={(v) => v.target.value !== lines(e.bullets) && onSave({ bullets: toBullets(v.target.value) })} />
      </label>
    </div>
  );
}

function LinksEditor({ links, onSave, disabled }) {
  const list = links || [];
  const set = (i, patch) => onSave(list.map((l, j) => (i === j ? { ...l, ...patch } : l)));
  return (
    <div className="resume-links">
      <div className="resume-links-head">
        <span>Links</span>
        <Button variant="secondary" disabled={disabled} onClick={() => onSave([...list, { label: '', url: '' }])}>+ Add</Button>
      </div>
      {list.map((l, i) => (
        <div className="resume-link-row" key={i}>
          <input defaultValue={l.label} placeholder="GitHub" disabled={disabled}
            onBlur={(e) => e.target.value !== l.label && set(i, { label: e.target.value })} />
          <input defaultValue={l.url} placeholder="https://github.com/you" disabled={disabled}
            onBlur={(e) => e.target.value !== l.url && set(i, { url: e.target.value })} />
          <button className="ibtn danger" disabled={disabled} onClick={() => onSave(list.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
    </div>
  );
}
