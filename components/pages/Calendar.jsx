'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import Modal from '@/components/Modal';
import EventForm from '@/components/EventForm';
import {
  fmtTime, ymd, parseYmd, addDays, today,
  WEEK, WEEK_FULL, MONTHS,
} from '@/lib/format';
import { hourBounds, layoutDay } from '@/lib/calendar';

const HOUR_PX = 46;
const SNAP_MIN = 30;

function monthMatrix(cursor) {
  const d = parseYmd(cursor);
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const startYmd = addDays(ymd(first), -first.getDay());
  return {
    monthIndex: d.getMonth(),
    cells: Array.from({ length: 42 }, (_, i) => addDays(startYmd, i)),
  };
}

function weekStart(cursor) {
  const d = parseYmd(cursor);
  return addDays(cursor, -d.getDay());
}

function hourLabel(h) {
  const ampm = h >= 12 && h < 24 ? 'p' : 'a';
  const hr = h % 12 || 12;
  return `${hr}${ampm}`;
}

export default function Calendar() {
  const [view, setView] = useState('month');
  const [cursor, setCursor] = useState(today());
  const [data, setData] = useState({ occurrences: [], tasks: [], birthdays: [] });
  const [creating, setCreating] = useState(null); // { date, time }
  const [editEvent, setEditEvent] = useState(null); // event object
  const [classInfo, setClassInfo] = useState(null); // occurrence object
  const [err, setErr] = useState(null);
  // Next's useSearchParams is read-only (react-router's returned a
  // [params, setParams] pair), so clearing the param goes through the router.
  const params = useSearchParams();
  const router = useRouter();

  // Opened from a quick-action (?add=1): jump straight into "new appointment".
  useEffect(() => {
    if (params.get('add') === '1') {
      setCreating({ date: today(), time: '' });
      // replace, not push: the quick-action shouldn't leave a back-button trap.
      router.replace('/calendar', { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Visible range depends on the view.
  const range = useMemo(() => {
    if (view === 'month') {
      const { cells } = monthMatrix(cursor);
      return { start: cells[0], end: cells[41], days: null };
    }
    if (view === 'week') {
      const ws = weekStart(cursor);
      const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
      return { start: days[0], end: days[6], days };
    }
    return { start: cursor, end: cursor, days: [cursor] };
  }, [view, cursor]);

  // Sequence-gated: flicking through months fires overlapping requests, and an
  // older response landing last would repaint the calendar with the wrong
  // range's data. Only the newest fetch may write state.
  const loadSeq = useRef(0);
  function load() {
    const seq = ++loadSeq.current;
    api
      .get(`/calendar?start=${range.start}&end=${range.end}`)
      .then((d) => { if (seq === loadSeq.current) { setData(d); setErr(null); } })
      .catch((e) => {
        if (seq !== loadSeq.current) return;
        // Silently blanking the grid made a failed fetch look like an empty
        // month. Keep what's on screen and say what happened.
        setErr(e.message);
      });
  }
  useEffect(load, [range.start, range.end]);

  // Live refresh: the os_events bus mirrors every mutation to /api/os/ws, so
  // reload whenever a calendar-relevant source changes (Jarvis creating or
  // deleting an event by voice, a task edited in another tab, …) — no need to
  // leave the page and come back. loadRef keeps the socket effect mounted once
  // while always calling the latest load() (which closes over the range).
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws, closed = false, retry = null;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'os.event' && ['events', 'classes', 'tasks', 'medical'].includes(m.source)) {
          loadRef.current();
        }
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 2000); };
    };
    connect();
    // The retry timer has to be cleared too: unmounting while a reconnect was
    // already pending left the timer to fire afterwards and open a socket that
    // nothing owned — which then reconnected forever on its own onclose.
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, []);

  const byDate = useMemo(() => {
    const empty = () => ({ occ: [], tasks: [], bdays: [] });
    const m = {};
    for (const o of data.occurrences) (m[o.date] ||= empty()).occ.push(o);
    for (const t of data.tasks) {
      const d = (t.due_date || '').slice(0, 10);
      if (d) (m[d] ||= empty()).tasks.push(t);
    }
    for (const b of data.birthdays || []) (m[b.date] ||= empty()).bdays.push(b);
    return m;
  }, [data]);

  function navigate(delta) {
    if (view === 'month') {
      const d = parseYmd(cursor);
      d.setDate(1);
      d.setMonth(d.getMonth() + delta);
      setCursor(ymd(d));
    } else if (view === 'week') {
      setCursor(addDays(cursor, delta * 7));
    } else {
      setCursor(addDays(cursor, delta));
    }
  }

  const title = useMemo(() => {
    const d = parseYmd(cursor);
    if (view === 'month') return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    if (view === 'day')
      return `${WEEK_FULL[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    const a = parseYmd(range.start);
    const b = parseYmd(range.end);
    const left = `${MONTHS[a.getMonth()].slice(0, 3)} ${a.getDate()}`;
    const right =
      a.getMonth() === b.getMonth()
        ? `${b.getDate()}`
        : `${MONTHS[b.getMonth()].slice(0, 3)} ${b.getDate()}`;
    return `${left} – ${right}, ${b.getFullYear()}`;
  }, [view, cursor, range]);

  const refresh = () => {
    setCreating(null);
    setEditEvent(null);
    load();
  };

  function openOcc(o) {
    if (o.source_type === 'event') {
      // A deleted-underneath event 404s; say so instead of leaving a dead click.
      api.get(`/events/${o.source_id}`).then(setEditEvent).catch((e) => setErr(e.message));
    } else {
      setClassInfo(o);
    }
  }

  // Jump to a specific day (from "+N more", which used to open the new-event
  // modal — so the hidden items stayed hidden).
  function openDay(d) { setCursor(d); setView('day'); }

  // ← / → step the view, T returns to today. Skipped while typing or while a
  // modal owns the screen.
  const anyModal = Boolean(creating || editEvent || classInfo);
  useEffect(() => {
    if (anyModal) return;
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); navigate(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); navigate(1); }
      else if (e.key === 't' || e.key === 'T') { setCursor(today()); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <section>
      <div className="page-head">
        <h1 className="page-title">Calendar</h1>
        <Button onClick={() => setCreating({ date: cursor, time: '' })}>
          ＋ Appointment
        </Button>
      </div>

      {err && <div className="form-err">Couldn’t load the calendar — {err}</div>}

      <div className="cal-toolbar">
        <div className="cal-nav">
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>‹</Button>
          <Button variant="ghost" size="sm" onClick={() => setCursor(today())}>Today</Button>
          <Button variant="ghost" size="sm" onClick={() => navigate(1)}>›</Button>
          <Button variant="ghost" size="sm" onClick={load} title="Refresh calendar">↻</Button>
        </div>
        <div className="cal-title">{title}</div>
        <div className="view-switch">
          {['month', 'week', 'day'].map((v) => (
            <button
              key={v}
              className={'vs-btn' + (view === v ? ' on' : '')}
              onClick={() => setView(v)}
            >
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {view === 'month' ? (
        <MonthGrid
          cursor={cursor}
          byDate={byDate}
          onDay={(d) => setCreating({ date: d, time: '' })}
          onMore={openDay}
          onOcc={openOcc}
        />
      ) : (
        <TimeGrid
          days={range.days}
          byDate={byDate}
          onSlot={(d, time) => setCreating({ date: d, time })}
          onOcc={openOcc}
        />
      )}

      <div className="cal-legend">
        <span className="lg lg-class">Class</span>
        <span className="lg lg-event">Appointment</span>
        <span className="lg lg-task">Task due</span>
        <span className="lg lg-bday">Birthday</span>
      </div>

      {creating && (
        <Modal title="New appointment" onClose={() => setCreating(null)} wide>
          <EventForm
            date={creating.date}
            time={creating.time}
            onSaved={refresh}
            onClose={() => setCreating(null)}
            onDeleted={refresh}
          />
        </Modal>
      )}

      {editEvent && (
        <Modal title="Edit appointment" onClose={() => setEditEvent(null)} wide>
          <EventForm
            event={editEvent}
            onSaved={refresh}
            onClose={() => setEditEvent(null)}
            onDeleted={refresh}
          />
        </Modal>
      )}

      {classInfo && (
        <Modal title={classInfo.title} onClose={() => setClassInfo(null)}>
          <div className="occ-detail">
            <p><b>{classInfo.date}</b> · {fmtTime(classInfo.start_time)}–{fmtTime(classInfo.end_time)}</p>
            {classInfo.location && <p>📍 {classInfo.location}</p>}
            <p className="muted">Attendance: {classInfo.attendance_status || 'upcoming'}</p>
            <p className="note">Class meetings are generated from the term schedule.</p>
            <div className="form-actions">
              <span className="spacer" />
              {/* asChild: a real navigation link that wears the button's look. */}
              <Button variant="ghost" asChild>
                <Link href="/classes" onClick={() => setClassInfo(null)}>
                  Edit in Classes <ArrowRight className="size-4" />
                </Link>
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

function MonthGrid({ cursor, byDate, onDay, onMore, onOcc }) {
  const { monthIndex, cells } = monthMatrix(cursor);
  const todayStr = today();
  return (
    <div className="cal-month">
      <div className="month-head">
        {WEEK.map((w) => (
          <div key={w} className="mh-cell">{w}</div>
        ))}
      </div>
      <div className="month-grid">
        {cells.map((d) => {
          const outside = parseYmd(d).getMonth() !== monthIndex;
          const items = byDate[d] || { occ: [], tasks: [], bdays: [] };
          const shown = items.occ.slice(0, 3);
          const shownTasks = items.tasks.slice(0, 2);
          // Was `occ.length - shown.length + tasks.length`, which counted the
          // tasks that ARE rendered — two visible tasks read as "+2 more".
          const extra = (items.occ.length - shown.length) + (items.tasks.length - shownTasks.length);
          return (
            <div
              key={d}
              className={'month-cell' + (outside ? ' outside' : '') + (d === todayStr ? ' is-today' : '')}
              role="button"
              tabIndex={0}
              aria-label={`${d} — ${items.occ.length} scheduled, ${items.tasks.length} tasks due`}
              onClick={() => onDay(d)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return; // let chips handle their own keys
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDay(d); }
              }}
            >
              <div className="mc-date">{parseYmd(d).getDate()}</div>
              {(items.bdays || []).map((b) => (
                <div
                  key={'b' + b.id}
                  className="chip chip-bday"
                  title={`${b.name}'s birthday${b.turns ? ` — turns ${b.turns}` : ''}`}
                >
                  🎂 {b.name}
                </div>
              ))}
              {shown.map((o) => (
                <button
                  key={'o' + o.id}
                  className={`chip chip-${o.source_type} cat-${o.category || ''}`}
                  onClick={(e) => { e.stopPropagation(); onOcc(o); }}
                  title={o.title}
                >
                  {o.start_time && <span className="chip-t">{fmtTime(o.start_time)}</span>}
                  {o.title}
                </button>
              ))}
              {shownTasks.map((t) => (
                // Completed tasks kept rendering as a plain "⚑ due" chip, so a
                // finished task looked identical to an outstanding one.
                <div
                  key={'t' + t.id}
                  className={'chip chip-task prio-' + t.priority + (t.status === 'done' ? ' is-done' : '')}
                  title={t.status === 'done' ? `${t.title} — done` : t.title}
                >
                  {t.status === 'done' ? '✓' : '⚑'} {t.title}
                </div>
              ))}
              {extra > 0 && (
                <button
                  className="chip-more"
                  onClick={(e) => { e.stopPropagation(); onMore(d); }}
                  title="Open this day"
                >
                  +{extra} more
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TimeGrid({ days, byDate, onSlot, onOcc }) {
  const todayStr = today();
  const template = `54px repeat(${days.length}, minmax(0, 1fr))`;

  // The now-line was computed once per render and then sat frozen — on a page
  // left open it drifted hours out of date. Re-tick every half minute.
  const [nowMin, setNowMin] = useState(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });
  useEffect(() => {
    const id = setInterval(() => {
      const n = new Date();
      setNowMin(n.getHours() * 60 + n.getMinutes());
    }, 30000);
    return () => clearInterval(id);
  }, []);

  // Widen the window to cover anything scheduled outside 7am–10pm, so an early
  // or late event lands at its real position instead of being clamped to the
  // top of the grid (or drawn past the bottom of it).
  const { startHour, endHour } = useMemo(
    () => hourBounds(days.flatMap((d) => byDate[d]?.occ || [])),
    [days, byDate]
  );

  const hours = Array.from({ length: endHour - startHour + 1 }, (_, i) => startHour + i);
  const gridHeight = HOUR_PX * (endHour - startHour);
  const topOf = (min) => ((min - startHour * 60) / 60) * HOUR_PX;

  // Clicking empty space now prefills the time you clicked (snapped to 30 min)
  // rather than always opening a timeless appointment.
  function slotFromClick(e, d) {
    const rect = e.currentTarget.getBoundingClientRect();
    const min = startHour * 60 + ((e.clientY - rect.top) / HOUR_PX) * 60;
    const snapped = Math.max(0, Math.min(23 * 60 + 30, Math.round(min / SNAP_MIN) * SNAP_MIN));
    const hh = String(Math.floor(snapped / 60)).padStart(2, '0');
    const mm = String(snapped % 60).padStart(2, '0');
    onSlot(d, `${hh}:${mm}`);
  }

  return (
    <div className="cal-time">
      <div className="week-head" style={{ gridTemplateColumns: template }}>
        <div className="wh-corner" />
        {days.map((d) => {
          const dt = parseYmd(d);
          return (
            <div key={d} className={'wh-day' + (d === todayStr ? ' is-today' : '')}>
              <span>{WEEK[dt.getDay()]}</span>
              <b>{dt.getDate()}</b>
            </div>
          );
        })}
      </div>

      <div className="allday-row" style={{ gridTemplateColumns: template }}>
        <div className="ad-corner">all-day</div>
        {days.map((d) => {
          const items = byDate[d] || { occ: [], tasks: [], bdays: [] };
          const allday = items.occ.filter((o) => !o.start_time);
          return (
            <div key={d} className="ad-cell" onClick={() => onSlot(d, '')}>
              {(items.bdays || []).map((b) => (
                <div
                  key={'b' + b.id}
                  className="chip chip-bday"
                  title={`${b.name}'s birthday${b.turns ? ` — turns ${b.turns}` : ''}`}
                >
                  🎂 {b.name}
                </div>
              ))}
              {allday.map((o) => (
                <button key={o.id} className={`chip chip-${o.source_type}`} onClick={(e) => { e.stopPropagation(); onOcc(o); }}>
                  {o.title}
                </button>
              ))}
              {items.tasks.map((t) => (
                <div key={'t' + t.id} className={'chip chip-task prio-' + t.priority}>⚑ {t.title}</div>
              ))}
            </div>
          );
        })}
      </div>

      <div className="timegrid" style={{ gridTemplateColumns: template }}>
        {/* Labels are absolutely placed on their own gridline; laying them out
            as 46px boxes made the gutter one row taller than the columns. */}
        <div className="tg-gutter" style={{ height: gridHeight }}>
          {hours.map((h) => (
            <div key={h} className="tg-hour" style={{ top: topOf(h * 60) }}>
              {hourLabel(h)}
            </div>
          ))}
        </div>
        {days.map((d) => {
          const blocks = layoutDay(byDate[d]?.occ || []);
          return (
            <div
              key={d}
              className="tg-col"
              style={{ height: gridHeight, backgroundSize: `100% ${HOUR_PX}px` }}
              onClick={(e) => slotFromClick(e, d)}
            >
              {d === todayStr && nowMin >= startHour * 60 && nowMin <= endHour * 60 && (
                <div className="now-line" style={{ top: topOf(nowMin) }} />
              )}
              {blocks.map(({ o, start, end, col, cols }) => (
                <button
                  key={o.id}
                  className={`event-block block-${o.source_type} cat-${o.category || ''}`}
                  style={{
                    top: topOf(start),
                    height: Math.max(20, Math.min(end, endHour * 60) - start) / 60 * HOUR_PX,
                    left: `calc(${(col / cols) * 100}% + 3px)`,
                    width: `calc(${100 / cols}% - 6px)`,
                    right: 'auto',
                  }}
                  onClick={(e) => { e.stopPropagation(); onOcc(o); }}
                  title={`${o.title} · ${fmtTime(o.start_time)}${o.end_time ? `–${fmtTime(o.end_time)}` : ''}`}
                >
                  <span className="eb-title">{o.title}</span>
                  <span className="eb-time">{fmtTime(o.start_time)}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
