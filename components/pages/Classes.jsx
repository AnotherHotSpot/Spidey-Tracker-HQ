'use client';

import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import Modal from '@/components/Modal';
import ClassForm from '@/components/ClassForm';
import SyllabusImport from '@/components/SyllabusImport';
import AttendanceLog from '@/components/AttendanceLog';
import { fmtTime } from '@/lib/format';

const DAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function DayPills({ days }) {
  const set = new Set((days || '').split(',').filter(Boolean));
  const on = DAY_ORDER.filter((d) => set.has(d));
  return (
    // Single letters made Tue/Thu and Sat/Sun identical (T, T, S, S). Two
    // letters disambiguate, and the group is labelled for screen readers.
    <div className="pills" role="img" aria-label={on.length ? `Meets ${on.join(', ')}` : 'No meeting days set'}>
      {DAY_ORDER.map((d) => (
        <span key={d} className={'pill' + (set.has(d) ? ' on' : '')} title={d}>
          {d.slice(0, 2)}
        </span>
      ))}
    </div>
  );
}

// The attendance strip on a class card: today's meeting gets one-click
// went/missed buttons, and underneath sits the running record. Everything it
// needs comes from /attendance/summary, so no card fetches on its own.
function AttendanceStrip({ att, attError, busy, onMark, onOpen }) {
  const today = att?.today;
  const recorded = att ? att.attended + att.missed + att.excused : 0;
  // A failed summary fetch used to render as "No attendance recorded yet",
  // which is indistinguishable from genuinely having none.
  if (attError) {
    return (
      <div className="att-strip">
        <button type="button" className="att-stat" onClick={onOpen}>Record unavailable — open to retry</button>
      </div>
    );
  }
  const marked = today && today.attendance_status !== 'upcoming' && today.attendance_status !== 'pending';

  return (
    <div className="att-strip">
      {today ? (
        <div className="att-today">
          <span className="att-today-when">
            Today{today.start_time ? ` · ${fmtTime(today.start_time)}` : ''}
          </span>
          <span className="att-actions">
            <Button
              size="sm"
              variant={today.attendance_status === 'attended' ? 'default' : 'ghost'}
              aria-pressed={today.attendance_status === 'attended'}
              disabled={busy}
              onClick={() => onMark(today, 'attended')}
            >
              ✓ I attended
            </Button>
            <Button
              size="sm"
              variant={today.attendance_status === 'missed' ? 'destructive' : 'ghost'}
              aria-pressed={today.attendance_status === 'missed'}
              disabled={busy}
              onClick={() => onMark(today, 'missed')}
            >
              ✕ Missed
            </Button>
          </span>
        </div>
      ) : (
        <div className="att-today att-today-none">
          <span className="att-today-when">No meeting today</span>
        </div>
      )}

      <button type="button" className="att-stat" onClick={onOpen}>
        {recorded === 0
          ? 'No attendance recorded yet — open the record'
          : `${att.attended} attended · ${att.missed} missed${
              att.excused ? ` · ${att.excused} excused` : ''
            }${att.rate === null ? '' : ` · ${att.rate}%`}`}
      </button>
      {marked && <span className="att-done">Recorded for today.</span>}
    </div>
  );
}

export default function Classes() {
  const [classes, setClasses] = useState(null);
  const [attendance, setAttendance] = useState({}); // class_id -> summary row
  const [editing, setEditing] = useState(null); // class object or 'new'
  const [importing, setImporting] = useState(null); // class object whose syllabus is being imported
  const [logging, setLogging] = useState(null); // class whose attendance record is open
  const [busy, setBusy] = useState(null); // occurrence id being marked
  // Two kinds of failure, deliberately separate: `loadError` means the class
  // list itself never arrived (nothing to show), while `actionError` is a
  // failed mark/archive. They shared one state before, so a single failed
  // attendance click replaced the entire page with an error card and threw the
  // class list away.
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [attError, setAttError] = useState(false);
  // Next's useSearchParams is read-only (react-router's returned a
  // [params, setParams] pair), so clearing the param goes through the router.
  const params = useSearchParams();
  const router = useRouter();

  function load() {
    api.get('/classes').then((rows) => { setClasses(rows); setLoadError(null); }).catch((e) => setLoadError(e.message));
    loadAttendance();
  }
  function loadAttendance() {
    return api
      .get('/attendance/summary')
      .then((rows) => { setAttendance(Object.fromEntries(rows.map((r) => [r.class_id, r]))); setAttError(false); })
      // The record is a bonus; a class list that still renders beats an error
      // page. But it must not masquerade as "nothing recorded yet".
      .catch(() => setAttError(true));
  }
  useEffect(load, []);

  // Live refresh off the os_events bus: Spidey can mark attendance by voice
  // (mark_attendance), and without this an open Classes tab keeps showing the
  // record as it was before they spoke. loadRef keeps the socket mounted once
  // while always calling the current load(). Same shape as Calendar/Tasks —
  // including clearing the reconnect timer, which orphans a socket if missed.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws, closed = false, retry = null;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'os.event' && m.source === 'classes') loadRef.current();
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, []);

  async function mark(occ, status) {
    // Clicking the status it already has clears it — a mis-tap has to be undoable.
    const next = occ.attendance_status === status ? 'pending' : status;
    setBusy(occ.id);
    setActionError(null);
    try {
      await api.post(`/attendance/${occ.id}`, { status: next });
      await loadAttendance();
    } catch (e) {
      setActionError(e.message);
    } finally {
      setBusy(null);
    }
  }

  // The `active` column has existed since the first schema and nothing could
  // ever set it — so a finished semester's classes stayed on the page forever,
  // at full prominence, alongside the ones you are actually taking.
  async function setArchived(cls, archived) {
    setActionError(null);
    try {
      await api.patch(`/classes/${cls.id}`, { active: archived ? 0 : 1 });
      load();
    } catch (e) {
      setActionError(e.message);
    }
  }

  // Opened from a quick-action (?add=1): jump straight into "add class".
  useEffect(() => {
    if (params.get('add') === '1') {
      setEditing('new');
      // replace, not push: the quick-action shouldn't leave a back-button trap.
      router.replace('/classes', { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => setEditing(null);
  const saved = () => {
    close();
    load();
  };

  if (loadError) return <Card className="text-destructive border-destructive">Failed to load: {loadError}</Card>;

  const active = classes?.filter((c) => c.active !== 0) ?? [];
  const archived = classes?.filter((c) => c.active === 0) ?? [];

  const renderCard = (c) => {
    const att = attendance[c.id];
    // A class can save perfectly and generate NOTHING — no days picked, or a
    // term too short to contain one. Nothing said so before; the record just
    // sat there empty looking broken.
    const noMeetings = !attError && att == null && Boolean(c.term_start && c.term_end);
    return (
          <Card key={c.id} className={'class-card' + (c.active === 0 ? ' is-archived' : '')}>
            <div className="class-head">
              <h2 className="class-name">{c.name}</h2>
              <span className={'mode-badge mode-' + c.email_mode}>
                {c.email_mode === 'auto' ? 'AUTO' : 'REVIEW'}
              </span>
            </div>
            <DayPills days={c.days} />
            <div className="class-meta">
              {(c.start_time || c.end_time) && (
                <span>🕑 {fmtTime(c.start_time)}–{fmtTime(c.end_time)}</span>
              )}
              {c.location && <span>📍 {c.location}</span>}
              {c.professor_name && <span>👤 {c.professor_name}</span>}
            </div>
            {c.professor_email && (
              <div className="class-sub">{c.professor_email}</div>
            )}
            {c.term_start && (
              <div className="class-sub">
                Term {c.term_start} → {c.term_end}
              </div>
            )}

            {noMeetings && (
              <p className="class-warn">
                ⚠ This schedule generates no meetings
                {c.days ? ' in that term' : ' — no meeting days are set'}. Edit the class to fix it.
              </p>
            )}

            <AttendanceStrip
              att={att}
              attError={attError}
              busy={busy != null && busy === att?.today?.id}
              onMark={mark}
              onOpen={() => setLogging(c)}
            />

            <div className="card-actions">
              <Button
                variant="ghost" size="sm" onClick={() => setLogging(c)}
                title="Every meeting of the term — mark what you attended"
              >
                📋 Attendance
              </Button>
              <Button
                variant="ghost" size="sm" onClick={() => setImporting(c)}
                title="Upload the syllabus — Spidey turns it into the semester's assignment list"
              >
                📄 Syllabus
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setEditing(c)}>
                Edit
              </Button>
              <Button
                variant="ghost" size="sm"
                onClick={() => setArchived(c, c.active !== 0)}
                title={c.active === 0 ? 'Put this class back on the board' : 'Keep the record, take it off the board'}
              >
                {c.active === 0 ? '↩ Restore' : '📦 Archive'}
              </Button>
            </div>
          </Card>
    );
  };

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Classes</h1>
          <p className="page-sub">
            {classes
              ? `${active.length} class${active.length === 1 ? '' : 'es'}${archived.length ? ` · ${archived.length} archived` : ''}`
              : 'Loading…'}
          </p>
        </div>
        <Button onClick={() => setEditing('new')}>
          ＋ Add class
        </Button>
      </div>

      {actionError && <div className="form-err">{actionError}</div>}
      {attError && (
        <div className="form-err">
          Couldn’t load the attendance records — the classes below are real, their records just aren’t shown.
        </div>
      )}

      {classes && classes.length === 0 && (
        <Card className="text-muted-foreground">
          No classes yet. Add one — HQ will generate every meeting across the term.
        </Card>
      )}

      <div className="grid">{active.map(renderCard)}</div>

      {archived.length > 0 && (
        <>
          <button className="pl-sort" style={{ marginTop: 16 }} onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
            {showArchived ? '▾' : '▸'} Archived · {archived.length}
          </button>
          {showArchived && <div className="grid" style={{ marginTop: 12 }}>{archived.map(renderCard)}</div>}
        </>
      )}

      {logging && (
        <Modal title={`Attendance — ${logging.name.trim()}`} onClose={() => setLogging(null)} wide>
          <AttendanceLog cls={logging} onChanged={loadAttendance} />
        </Modal>
      )}

      {importing && (
        <Modal title={`Import syllabus — ${importing.name}`} onClose={() => setImporting(null)} wide>
          <SyllabusImport
            cls={importing}
            onClose={() => setImporting(null)}
            onDone={() => { setImporting(null); router.push('/tasks'); }}
          />
        </Modal>
      )}

      {editing && (
        <Modal
          title={editing === 'new' ? 'Add class' : 'Edit class'}
          onClose={close}
          wide
        >
          <ClassForm
            cls={editing === 'new' ? null : editing}
            onSaved={saved}
            onDeleted={saved}
            onClose={close}
          />
        </Modal>
      )}
    </section>
  );
}
