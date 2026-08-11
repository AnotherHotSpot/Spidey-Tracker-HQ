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
import { DocProvider, useDoc } from '@/components/resume/DocContext';
import { ResumeDocument } from '@/components/resume/templates';
import { TEMPLATE_LIST, FONT_NAMES, ACCENTS, LEVEL_TYPES, PAGE_FORMATS, SECTION_LABELS } from '@/components/resume/design';
import { SECTION_KEYS, uid } from '@/lib/resume/schema';
import '@/components/resume/fonts';
import '@/components/resume/sheet.css';
import './resume.css';

// The Résumé tab — a port of Reactive Resume (github.com/AmruthPillai/Reactive-Resume,
// MIT) onto HQ's stack.
//
// THE DOCUMENT IS THE EDITOR. The sheet on screen is a real mm-sized page and
// every piece of text on it is click-to-edit in place; there is no form panel.
// That works across all templates because fields bind by document PATH — see
// components/resume/fields.jsx.
//
// What lives where:
//   lib/resume/schema.js      the v5 ResumeData shape (round-trips with rxresu.me)
//   lib/resume/paths.js       the five ops every write goes through
//   components/resume/kit.jsx the shared Section/item renderers
//   components/resume/templates/  the five ported looks
//
// Pagination is MANUAL, like upstream: sections are assigned to pages in the
// Layout panel. Page.jsx warns when a page overflows, which upstream doesn't.
//
// While the Content Protocol is active the API masks reads and refuses writes
// (409 from proxy.js), so the page goes read-only and says why.
//
// NOTE: naming uses an in-app <Modal>, never window.prompt() — prompt() THROWS
// in Electron and in embedded webviews, which made every New/Duplicate/Rename
// button silently do nothing. Don't reintroduce it.

export default function Resume() {
  const [list, setList] = useState([]);
  const [id, setId] = useState(null);
  const [resume, setResume] = useState(null);
  const [err, setErr] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [importing, setImporting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [panel, setPanel] = useState(null);       // 'design' | 'layout' | null
  const { protocols } = useProtocols();
  const masked = !!protocols?.content?.active;
  const dragDepth = useRef(0);
  const idRef = useRef(null);

  const loadList = useCallback(async () => {
    const rows = await api.get('/resume');
    setList(rows);
    return rows;
  }, []);

  useEffect(() => {
    loadList().then((rows) => {
      if (!rows.length) { setResume(null); setId(null); return; }
      setId((rows.find((r) => r.is_master) || rows[0]).id);
    }).catch((e) => setErr(e.message));
  }, [loadList]);

  // `masked` is a dep on purpose: flipping the Content Protocol changes what the
  // server returns, so the document must be re-fetched to start (or stop)
  // showing stand-in data.
  useEffect(() => {
    if (!id) return;
    idRef.current = id;
    api.get(`/resume/${id}`).then(setResume).catch((e) => setErr(e.message));
  }, [id, masked]);

  // Live-refresh when something else edits this résumé — which for HQ means Spidey
  // acting on a voice command. Without this an "add my new job" lands in the
  // database and the sheet keeps showing the old document until you switch
  // versions. Same pattern as Calendar.jsx.
  useEffect(() => {
    if (!id) return undefined;
    let socket;
    let closed = false;
    let retry;
    let pending = false;   // an event arrived while a field was being edited

    const editing = () => !!document.activeElement?.classList?.contains('rr-f');
    const refresh = () => {
      pending = false;
      api.get(`/resume/${idRef.current}`).then(setResume).catch(() => {});
    };
    // Never yank the document out from under an in-progress edit — the refetch
    // replaces the node the caret is sitting in. But DON'T just drop the update:
    // deferring it to the next focusout is what stops a voice edit made while
    // you were typing from staying invisible until you switch versions.
    const onFocusOut = () => { if (pending && !editing()) setTimeout(() => { if (!editing()) refresh(); }, 0); };
    document.addEventListener('focusout', onFocusOut);

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${proto}//${window.location.host}/api/os/ws`);
      socket.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg?.type !== 'os.event' || msg.source !== 'resume') return;
        if (editing()) { pending = true; return; }
        refresh();
      };
      socket.onclose = () => { if (!closed) retry = setTimeout(connect, 2000); };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      document.removeEventListener('focusout', onFocusOut);
      socket?.close();
    };
  }, [id]);

  async function submitDialog(label) {
    const name = label.trim();
    if (!name) return;
    const { kind } = dialog;
    setDialog(null); setErr(null);
    try {
      if (kind === 'new') {
        const d = await api.post('/resume', { label: name });
        await loadList(); setId(d.id); setResume(d);
      } else if (kind === 'duplicate') {
        const d = await api.post(`/resume/${id}/duplicate`, { label: name });
        await loadList(); setId(d.id); setResume(d);
      } else if (kind === 'rename') {
        setResume(await api.put(`/resume/${id}`, { label: name }));
        await loadList();
      }
    } catch (e) { setErr(e.message); }
  }

  async function runImport({ file, text, label }) {
    setImporting(true); setErr(null);
    try {
      const body = { label };
      if (file) {
        if (/\.json$/i.test(file.name)) body.json = JSON.parse(await file.text());
        else if (/\.(txt|md|markdown)$/i.test(file.name)) body.text = await file.text();
        else {
          // Binary (pdf/docx) → base64. readAsDataURL avoids blowing the stack
          // the way btoa(String.fromCharCode(...bytes)) does on real files.
          const dataUrl = await new Promise((res, rej) => {
            const r = new FileReader();
            r.onload = () => res(r.result);
            r.onerror = () => rej(new Error('Could not read that file.'));
            r.readAsDataURL(file);
          });
          body.filename = file.name;
          body.data = String(dataUrl).split(',')[1];
        }
      } else body.text = text;

      const out = await api.post('/resume/import', body);
      await loadList();
      setId(out.resume.id); setResume(out.resume);
      setImporting(false);
      if (out.warning) setErr(out.warning);
      return out;
    } catch (e) {
      setImporting(false); setErr(e.message); throw e;
    }
  }

  const importFile = (file) => {
    if (!file || masked) return;
    runImport({ file, label: file.name.replace(/\.[^.]+$/, '') }).catch(() => {});
  };
  const dragProps = {
    onDragEnter: (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault(); dragDepth.current += 1; setDragging(true);
    },
    onDragOver: (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); },
    onDragLeave: () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); },
    onDrop: (e) => { e.preventDefault(); dragDepth.current = 0; setDragging(false); importFile(e.dataTransfer.files?.[0]); },
  };

  async function remove() {
    setMenuOpen(false);
    if (!confirm(`Delete “${resume.label}”? This cannot be undone.`)) return;
    await api.del(`/resume/${id}`);
    const rows = await loadList();
    setId(rows[0]?.id ?? null);
    setResume(rows[0] ? await api.get(`/resume/${rows[0].id}`) : null);
  }
  async function makeMaster() {
    setMenuOpen(false);
    setResume(await api.post(`/resume/${id}/master`, {}));
    await loadList();
  }

  /** Export the v5 document itself — the file rxresu.me can open. */
  function exportJson() {
    setMenuOpen(false);
    const blob = new Blob([JSON.stringify(resume.data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(resume.label || 'resume').replace(/[^\w\- ]+/g, '')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /** Print. The Electron bridge suppresses Chromium's URL/date header, which
   *  window.print() cannot; the browser fallback is still correct, just uglier. */
  async function print() {
    const label = (resume?.label || 'resume').replace(/[^\w\- ]+/g, '');
    if (window.hqDesktop?.savePdf) {
      try {
        const out = await window.hqDesktop.savePdf({ name: `${label}.pdf`, format: resume.data.metadata.page.format });
        if (out?.error) setErr(out.error);
        return;
      } catch { /* fall through to the browser path */ }
    }
    window.print();
  }

  if (err && !resume) {
    return <section><h1 className="page-title">Resume</h1><Card className="text-muted-foreground">{err}</Card></section>;
  }

  if (!resume) {
    return (
      <section {...dragProps}>
        <div className="page-head"><h1 className="page-title">Resume</h1></div>
        <Card className="text-muted-foreground">
          <Dropzone busy={importing} onFile={importFile} />
          <p style={{ margin: '14px 0 10px' }}>
            <strong>Drop the résumé you already have</strong> (PDF, DOCX, TXT, MD, or a JSON export
            from Reactive Resume) and Spidey lays it out into an editable document — or start blank.
            The first becomes your master; duplicate it per application.
          </p>
          <div className="form-actions" style={{ gap: 8 }}>
            <Button onClick={() => setDialog({ kind: 'import' })}>Upload / paste text</Button>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })}>Start blank</Button>
          </div>
          {err && <p style={{ color: 'var(--warn)', marginBottom: 0 }}>{err}</p>}
        </Card>
        {dragging && <div className="resume-dropveil no-print">Drop to import</div>}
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

  return (
    <section className="resume-page" {...dragProps}>
      {dragging && <div className="resume-dropveil no-print">Drop to import as a new version</div>}

      <div className="page-head no-print">
        <h1 className="page-title">Resume</h1>
        <Select value={String(id)} onValueChange={(v) => setId(Number(v))}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            {list.map((r) => <SelectItem key={r.id} value={String(r.id)}>{r.label}{r.is_master ? ' ★' : ''}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="resume-actions">
          <Button variant={panel === 'design' ? 'default' : 'secondary'} onClick={() => setPanel(panel === 'design' ? null : 'design')}>Design</Button>
          <Button variant={panel === 'layout' ? 'default' : 'secondary'} onClick={() => setPanel(panel === 'layout' ? null : 'layout')}>Layout</Button>
          <Button variant="secondary" onClick={() => setDialog({ kind: 'import' })} title="Import a PDF/DOCX/TXT/JSON résumé as a new version (or drop the file anywhere)">Upload</Button>
          <Button variant="secondary" onClick={() => setDialog({ kind: 'duplicate' })}>Duplicate</Button>
          <div className="resume-more">
            <Button variant="secondary" onClick={() => setMenuOpen((v) => !v)} title="More actions">⋯</Button>
            {menuOpen && (
              <>
                <div className="resume-menu-veil" onClick={() => setMenuOpen(false)} />
                <div className="resume-menu">
                  <button onClick={() => { setMenuOpen(false); setDialog({ kind: 'new' }); }}>New blank résumé</button>
                  <button onClick={() => { setMenuOpen(false); setDialog({ kind: 'rename' }); }}>Rename</button>
                  {!resume.is_master && <button onClick={makeMaster}>Set as master</button>}
                  <button onClick={exportJson}>Export JSON</button>
                  <button className="danger" onClick={remove}>Delete</button>
                </div>
              </>
            )}
          </div>
          <Button onClick={print}>Save as PDF</Button>
        </div>
        {err && <Badge>{err}</Badge>}
      </div>

      {masked && (
        <Card className="text-muted-foreground no-print resume-masked">
          <strong>Content Protocol is on</strong> — this résumé is showing masked stand-in data and editing is
          disabled, so fake values can’t be saved over your real ones. Turn Content off to edit.
        </Card>
      )}

      <DocProvider resume={resume} onResume={setResume} readOnly={masked}>
        <Warnings warnings={resume.warnings} />
        {panel === 'design' && <DesignPanel />}
        {panel === 'layout' && <LayoutPanel />}
        <SavingBadge />
        <div className="rr-canvas">
          <ResumeDocument />
        </div>
      </DocProvider>

      {dialog?.kind === 'new' && (
        <NameDialog title="New résumé" label="Version name" initial="Master"
          onClose={() => setDialog(null)} onSubmit={submitDialog} />
      )}
      {dialog?.kind === 'duplicate' && (
        <NameDialog title="Duplicate résumé" label="Name for the copy" initial={`${resume.label} (copy)`}
          hint="A copy is independent — tailor it for one application without touching the original."
          onClose={() => setDialog(null)} onSubmit={submitDialog} />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog title="Rename résumé" label="Version name" initial={resume.label}
          onClose={() => setDialog(null)} onSubmit={submitDialog} />
      )}
      {dialog?.kind === 'import' && (
        <ImportDialog busy={importing} onClose={() => setDialog(null)} onImport={runImport} />
      )}
    </section>
  );
}

/** A quiet saving/error indicator, so a failed write is never silent. */
function SavingBadge() {
  const { busy, error, clearError } = useDoc();
  if (!busy && !error) return null;
  return (
    <div className="resume-saving no-print">
      {busy && <Badge variant="muted">saving…</Badge>}
      {error && <Badge onClick={clearError} title="Dismiss">{error}</Badge>}
    </div>
  );
}

/**
 * The failure mode upstream leaves silent: `metadata.layout` decides what
 * renders, so a section that isn't on a page is invisible with no explanation.
 */
function Warnings({ warnings }) {
  const { run, readOnly } = useDoc();
  const unplaced = warnings?.unplaced ?? [];
  if (!unplaced.length) return null;
  const label = (s) => SECTION_LABELS[s] ?? s;
  return (
    <Card className="no-print resume-warning">
      <strong>{unplaced.length} section{unplaced.length === 1 ? '' : 's'} won’t print</strong>{' '}
      — {unplaced.map(label).join(', ')} {unplaced.length === 1 ? 'has' : 'have'} content but{' '}
      {unplaced.length === 1 ? 'is' : 'are'} not placed on any page.
      {!readOnly && (
        <Button variant="secondary" style={{ marginLeft: 10 }}
          onClick={() => run(unplaced.map((s) => ({ op: 'insert', path: 'metadata.layout.pages.0.main', value: s })))}>
          Add {unplaced.length === 1 ? 'it' : 'them'} to page 1
        </Button>
      )}
    </Card>
  );
}

/** Template, colours, typography, page setup. */
function DesignPanel() {
  const { doc, commit, run, readOnly } = useDoc();
  const m = doc.metadata;
  const num = (path, value) => commit(path, Number(value));

  return (
    <Card className="no-print resume-panel">
      <div className="resume-panel-row">
        <label>Template</label>
        <div className="resume-templates">
          {TEMPLATE_LIST.map((t) => (
            <button key={t.id} type="button" title={t.blurb} disabled={readOnly}
              className={`resume-template${m.template === t.id ? ' on' : ''}`}
              onClick={() => commit('metadata.template', t.id)}>
              <span className={`resume-template-thumb thumb-${t.id}`} aria-hidden />
              {t.name}
            </button>
          ))}
        </div>
      </div>

      <div className="resume-panel-row">
        <label>Accent</label>
        <span className="resume-swatches">
          {ACCENTS.map((c) => (
            <button key={c} type="button" disabled={readOnly} title={c} style={{ background: c }}
              className={`swatch${m.design.colors.primary === c ? ' on' : ''}`}
              onClick={() => commit('metadata.design.colors.primary', c)} />
          ))}
        </span>
        <label>Ratings</label>
        <Select value={m.design.level.type} disabled={readOnly}
          onValueChange={(v) => commit('metadata.design.level.type', v)}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            {LEVEL_TYPES.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="resume-panel-row">
        <label>Font</label>
        <Select value={m.typography.body.fontFamily} disabled={readOnly}
          onValueChange={(v) => run([
            { op: 'set', path: 'metadata.typography.body.fontFamily', value: v },
            { op: 'set', path: 'metadata.typography.heading.fontFamily', value: v },
          ])}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            {FONT_NAMES.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}
          </SelectContent>
        </Select>

        <label>Size</label>
        <input type="range" min="7" max="14" step="0.5" disabled={readOnly}
          value={m.typography.body.fontSize}
          onChange={(e) => num('metadata.typography.body.fontSize', e.target.value)} />
        <span className="resume-num">{m.typography.body.fontSize}pt</span>

        <label>Line height</label>
        <input type="range" min="1" max="2" step="0.05" disabled={readOnly}
          value={m.typography.body.lineHeight}
          onChange={(e) => num('metadata.typography.body.lineHeight', e.target.value)} />
        <span className="resume-num">{m.typography.body.lineHeight}</span>
      </div>

      <div className="resume-panel-row">
        <label>Paper</label>
        <Select value={m.page.format} disabled={readOnly} onValueChange={(v) => commit('metadata.page.format', v)}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            {PAGE_FORMATS.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>

        <label>Margins</label>
        <input type="range" min="0" max="30" step="1" disabled={readOnly} title="Left / right"
          value={m.page.marginX} onChange={(e) => num('metadata.page.marginX', e.target.value)} />
        <input type="range" min="0" max="30" step="1" disabled={readOnly} title="Top / bottom"
          value={m.page.marginY} onChange={(e) => num('metadata.page.marginY', e.target.value)} />

        <label>Spacing</label>
        <input type="range" min="0" max="20" step="1" disabled={readOnly} title="Between sections"
          value={m.page.gapY} onChange={(e) => num('metadata.page.gapY', e.target.value)} />

        <label className="resume-check">
          <input type="checkbox" checked={m.page.hideIcons} disabled={readOnly}
            onChange={(e) => commit('metadata.page.hideIcons', e.target.checked)} />
          <span>Hide icons</span>
        </label>
        <label className="resume-check">
          <input type="checkbox" checked={m.page.hideSectionIcons} disabled={readOnly}
            onChange={(e) => commit('metadata.page.hideSectionIcons', e.target.checked)} />
          <span>Hide section icons</span>
        </label>
      </div>
    </Card>
  );
}

/**
 * Which sections are on which page. Manual, like upstream — that's what makes
 * two-column templates possible — but with the off-page sections shown, because
 * "where did my Awards go" is the question upstream's version can't answer.
 */
function LayoutPanel() {
  const { doc, run, readOnly } = useDoc();
  const pages = doc.metadata.layout.pages;
  const placed = new Set(pages.flatMap((p) => [...p.main, ...p.sidebar]));
  const all = ['summary', ...SECTION_KEYS, ...doc.customSections.map((c) => c.id)];
  const off = all.filter((s) => !placed.has(s));
  const label = (s) => SECTION_LABELS[s] ?? doc.customSections.find((c) => c.id === s)?.title ?? s;

  const removeFrom = (pi, col, s) => ({
    op: 'set', path: `metadata.layout.pages.${pi}.${col}`,
    value: pages[pi][col].filter((x) => x !== s),
  });

  const moveTo = (s, pi, col) => {
    const ops = pages.flatMap((p, i) => [
      ...(p.main.includes(s) ? [removeFrom(i, 'main', s)] : []),
      ...(p.sidebar.includes(s) ? [removeFrom(i, 'sidebar', s)] : []),
    ]);
    // Insert against the post-removal array so a same-column move lands right.
    const base = pages[pi][col].filter((x) => x !== s);
    ops.push({ op: 'set', path: `metadata.layout.pages.${pi}.${col}`, value: [...base, s] });
    run(ops);
  };

  const nudge = (pi, col, s, dir) => {
    const arr = [...pages[pi][col]];
    const i = arr.indexOf(s);
    const j = i + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    run([{ op: 'set', path: `metadata.layout.pages.${pi}.${col}`, value: arr }]);
  };

  return (
    <Card className="no-print resume-panel">
      <p className="resume-panel-hint">
        Pages are assigned by hand — nothing reflows on its own. The five templates shipped so far are
        single-column, so <strong>main and sidebar print as one flow</strong>; the split starts to matter
        with the two-column templates.
      </p>

      {pages.map((p, pi) => (
        <div key={pi} className="resume-layout-page">
          <div className="resume-layout-head">
            <strong>Page {pi + 1}</strong>
            {pages.length > 1 && !readOnly && (
              <button className="ibtn danger" title="Remove this page (its sections move to page 1)"
                onClick={() => run([
                  { op: 'set', path: 'metadata.layout.pages.0.main', value: [...pages[0].main, ...(pi === 0 ? [] : [...p.main, ...p.sidebar])] },
                  { op: 'remove', path: `metadata.layout.pages.${pi}` },
                ])}>✕</button>
            )}
          </div>
          {['main', 'sidebar'].map((col) => (
            <div key={col} className="resume-layout-col">
              <span className="resume-layout-label">{col}</span>
              <div className="resume-chips">
                {p[col].map((s) => (
                  <span key={s} className="resume-chip">
                    {label(s)}
                    {!readOnly && (
                      <>
                        <button title="Earlier" onClick={() => nudge(pi, col, s, -1)}>↑</button>
                        <button title="Later" onClick={() => nudge(pi, col, s, 1)}>↓</button>
                        <button title={col === 'main' ? 'Move to sidebar' : 'Move to main'}
                          onClick={() => moveTo(s, pi, col === 'main' ? 'sidebar' : 'main')}>⇄</button>
                        <button title="Take off the page" onClick={() => run([removeFrom(pi, col, s)])}>✕</button>
                      </>
                    )}
                  </span>
                ))}
                {!p[col].length && <span className="resume-chip-empty">empty</span>}
              </div>
            </div>
          ))}
        </div>
      ))}

      {!readOnly && (
        <Button variant="secondary"
          onClick={() => run([{ op: 'insert', path: 'metadata.layout.pages', value: { fullWidth: false, main: [], sidebar: [] } }])}>
          + Add page
        </Button>
      )}

      {!!off.length && (
        <div className="resume-layout-off">
          <span className="resume-layout-label">not on any page</span>
          <div className="resume-chips">
            {off.map((s) => (
              <span key={s} className="resume-chip muted">
                {label(s)}
                {!readOnly && <button title="Add to page 1" onClick={() => moveTo(s, 0, 'main')}>+</button>}
              </span>
            ))}
          </div>
        </div>
      )}

      {!readOnly && (
        <div className="resume-layout-add">
          <Button variant="secondary" onClick={() => {
            const cid = uid();
            run([
              { op: 'insert', path: 'customSections', value: { id: cid, type: 'projects', title: 'New section', icon: '', columns: 1, hidden: false, keepTogether: false, startOnNewPage: false, items: [] } },
              { op: 'insert', path: 'metadata.layout.pages.0.main', value: cid },
            ]);
          }}>+ Custom section</Button>
        </div>
      )}
    </Card>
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
          <input autoFocus value={v} onChange={(e) => setV(e.target.value)} />
        </label>
        {hint && <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '10px 0 0' }}>{hint}</p>}
      </form>
    </Modal>
  );
}

/* Click-or-drop file target, shared by the empty state and the Upload dialog. */
function Dropzone({ onFile, busy, compact }) {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`resume-dropzone${over ? ' over' : ''}${compact ? ' compact' : ''}`}
      onClick={() => !busy && inputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) onFile(e.dataTransfer.files?.[0]); }}
    >
      <input ref={inputRef} type="file" hidden accept=".pdf,.docx,.txt,.md,.markdown,.json"
        onChange={(e) => { onFile(e.target.files?.[0] || null); e.target.value = ''; }} />
      {busy
        ? <span>Reading and laying it out…</span>
        : <span><strong>Drop your résumé here</strong> or click to browse — PDF, DOCX, TXT, MD, JSON</span>}
    </div>
  );
}

function ImportDialog({ onClose, onImport, busy }) {
  const [file, setFile] = useState(null);
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState(null);
  const ready = !!file || text.trim().length > 40;

  async function go(f = file) {
    setError(null);
    try {
      await onImport({
        file: f, text: f ? undefined : text,
        label: label.trim() || (f ? f.name.replace(/\.[^.]+$/, '') : 'Imported résumé'),
      });
      onClose();
    } catch (e) { setError(e.message); }
  }

  return (
    <Modal title="Upload your résumé" onClose={onClose} wide footer={
      <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <span className="spacer" />
        <Button onClick={() => go()} disabled={!ready || busy}>{busy ? 'Reading it…' : 'Import'}</Button>
      </>
    }>
      <p style={{ marginTop: 0, color: 'var(--muted)', fontSize: 13 }}>
        Spidey reads it, lays it out into typed sections, and matches the template to how the document
        looks. A JSON export from Reactive Resume (rxresu.me) is read directly, no model needed.
        It becomes a new version; nothing existing is touched. Everything stays on this machine.
      </p>

      <Dropzone compact busy={busy} onFile={(f) => { if (f) { setFile(f); go(f); } }} />

      <div className="resume-import-or"><span>or paste the text</span></div>

      <label className="resume-field">
        <Textarea rows={7} value={text} disabled={busy}
          placeholder="Paste your résumé text here…" onChange={(e) => setText(e.target.value)} />
      </label>

      <label className="resume-field" style={{ marginTop: 10 }}>
        <span>Name this version (optional)</span>
        <Input value={label} disabled={busy} placeholder="Master" onChange={(e) => setLabel(e.target.value)} />
      </label>

      {busy && <p style={{ color: 'var(--muted)', fontSize: 12.5 }}>Reading and laying it out — this takes a few seconds.</p>}
      {error && <p style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</p>}
      <p style={{ color: 'var(--muted)', fontSize: 11.5, marginBottom: 0 }}>
        Scanned/image-only PDFs have no text to read — paste the text instead. If the layout can’t be parsed,
        the full text lands in the summary so nothing is lost.
      </p>
    </Modal>
  );
}
