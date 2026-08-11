'use client';

// Syllabus → semester assignment list, inside a Modal on the Classes page.
//
// Flow: pick (drop/browse a PDF/DOCX/TXT/MD, or paste the schedule text) →
// Spidey extracts the assignments (POST /classes/:id/syllabus, preview only) →
// review (every row editable/uncheckable — the model's dates are guesses until
// the user says otherwise) → apply (POST .../syllabus/apply creates the tasks,
// skipping ones that already exist) → done summary.
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

const KIND_ICON = {
  homework: '📝', quiz: '❓', exam: '🧠', project: '🛠️', paper: '📄',
  lab: '🧪', reading: '📖', discussion: '💬', other: '📌',
};

export default function SyllabusImport({ cls, onDone, onClose }) {
  const [stage, setStage] = useState('pick'); // pick | parsing | review | applying | done
  const [err, setErr] = useState(null);
  const [pasted, setPasted] = useState('');
  const [rows, setRows] = useState([]);       // [{...assignment, on:bool}]
  const [result, setResult] = useState(null); // {created, skipped}
  const [over, setOver] = useState(false);
  const fileRef = useRef(null);

  async function parse(body) {
    setStage('parsing'); setErr(null);
    try {
      const out = await api.post(`/classes/${cls.id}/syllabus`, body);
      if (!out.assignments.length) {
        setStage('pick');
        setErr('No assignments found in that document — try pasting just the schedule/assignments section.');
        return;
      }
      setRows(out.assignments.map((a) => ({ ...a, on: true })));
      setStage('review');
    } catch (e) {
      setStage('pick');
      setErr(e.message);
    }
  }

  async function fromFile(file) {
    if (!file) return;
    if (/\.(txt|md|markdown)$/i.test(file.name)) return parse({ text: await file.text() });
    // Binary (pdf/docx) → base64 via data URL, same trick as the résumé import.
    const dataUrl = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read that file.'));
      r.readAsDataURL(file);
    }).catch((e) => { setErr(e.message); return null; });
    if (dataUrl) parse({ filename: file.name, data: String(dataUrl).split(',')[1] });
  }

  async function apply() {
    setStage('applying'); setErr(null);
    try {
      const picked = rows.filter((r) => r.on).map(({ on, ...a }) => a);
      const out = await api.post(`/classes/${cls.id}/syllabus/apply`, { assignments: picked });
      setResult(out);
      setStage('done');
    } catch (e) {
      setStage('review');
      setErr(e.message);
    }
  }

  const edit = (i, patch) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const picked = rows.filter((r) => r.on).length;
  const undated = rows.filter((r) => r.on && !r.due_date).length;

  return (
    <div className="syllabus-import">
      {err && <p className="text-destructive text-sm mb-3">{err}</p>}

      {stage === 'pick' && (
        <>
          <div
            className={`cursor-pointer rounded-md border-2 border-dashed p-6 text-center text-sm transition-colors ${over ? 'border-primary bg-primary/10' : 'border-border text-muted-foreground'}`}
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); fromFile(e.dataTransfer.files?.[0]); }}
          >
            <input
              ref={fileRef} type="file" hidden accept=".pdf,.docx,.txt,.md,.markdown"
              onChange={(e) => fromFile(e.target.files?.[0])}
            />
            <span><strong>Drop the syllabus here</strong> or click to browse — PDF, DOCX, TXT, MD</span>
          </div>
          <p className="text-muted-foreground text-sm my-3">
            …or paste the schedule / assignment section:
          </p>
          <textarea
            className="w-full min-h-[120px] rounded-md border border-border bg-transparent p-2 text-sm"
            value={pasted} onChange={(e) => setPasted(e.target.value)}
            placeholder="Week 1 — HW1 due Fri Sept 12&#10;Week 3 — Quiz 1 …"
          />
          <div className="mt-3 flex justify-end">
            <Button disabled={!pasted.trim()} onClick={() => parse({ text: pasted })}>
              Extract assignments
            </Button>
          </div>
        </>
      )}

      {(stage === 'parsing' || stage === 'applying') && (
        <p className="text-muted-foreground py-6 text-center">
          {stage === 'parsing'
            ? 'Spidey is reading the syllabus and pulling out every assignment…'
            : 'Adding assignments…'}
        </p>
      )}

      {stage === 'review' && (
        <>
          <p className="text-sm text-muted-foreground mb-2">
            Found <strong>{rows.length}</strong> assignment{rows.length === 1 ? '' : 's'} — fix any
            dates Spidey got wrong and uncheck what you don’t want.
            {undated > 0 && <> <strong>{undated}</strong> had no date in the syllabus.</>}
          </p>
          <div className="max-h-[50vh] overflow-y-auto flex flex-col gap-1 pr-1">
            {rows.map((r, i) => (
              <label
                key={i}
                className={`flex items-center gap-2 rounded-md border border-border-soft px-2 py-1.5 text-sm ${r.on ? '' : 'opacity-45'}`}
              >
                <input type="checkbox" checked={r.on} onChange={(e) => edit(i, { on: e.target.checked })} />
                <span title={r.kind}>{KIND_ICON[r.kind] || KIND_ICON.other}</span>
                <input
                  className="flex-1 min-w-0 bg-transparent border-0 outline-none"
                  value={r.title} onChange={(e) => edit(i, { title: e.target.value })}
                />
                {r.priority === 'high' && <span className="text-destructive text-xs font-mono">HIGH</span>}
                <input
                  type="date"
                  className={`bg-transparent border rounded-md px-1 text-xs ${r.due_date ? 'border-border-soft' : 'border-destructive'}`}
                  value={r.due_date || ''} onChange={(e) => edit(i, { due_date: e.target.value || null })}
                />
              </label>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between">
            <Button variant="ghost" size="sm" onClick={() => { setRows([]); setStage('pick'); }}>
              ← Different file
            </Button>
            <Button disabled={!picked} onClick={apply}>
              Add {picked} assignment{picked === 1 ? '' : 's'} to {cls.name}
            </Button>
          </div>
        </>
      )}

      {stage === 'done' && result && (
        <div className="py-2">
          <p className="mb-3">
            ✅ Added <strong>{result.created.length}</strong> assignment{result.created.length === 1 ? '' : 's'} to{' '}
            <strong>{cls.name}</strong>
            {result.skipped > 0 && <> ({result.skipped} already existed and {result.skipped === 1 ? 'was' : 'were'} skipped)</>}
            . They’re on the Tasks page and the Calendar, due-date sorted.
          </p>
          <div className="flex gap-2 justify-end">
            <Button variant="secondary" onClick={onClose}>Close</Button>
            <Button onClick={onDone}>View tasks</Button>
          </div>
        </div>
      )}
    </div>
  );
}
