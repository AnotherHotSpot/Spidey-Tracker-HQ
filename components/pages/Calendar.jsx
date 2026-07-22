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
  fmtTime, ymd, parseYmd, addDays, today, toMinutes,
  WEEK, WEEK_FULL, MONTHS,
} from '@/lib/format';

const START_HOUR = 7;
const END_HOUR = 22;
const HOUR_PX = 46;
const HOURS = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, i) => START_HOUR + i);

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
  const ampm = h >= 12 ? 'p' : 'a';
  const hr = h % 12 || 12;
  return `${hr}${ampm}`;
}

export default function Calendar() {
  const [view, setView] = useState('month');
  const [cursor, setCursor] = useState(today());
  const [data, setData] = useState({ occurrences: [], tasks: [], birthdays: [] });
  const [creating, setCreating] = useState(null); // date string
  const [editEvent, setEditEvent] = useState(null); // event object
  const [classInfo, setClassInfo] = useState(null); // occurrence object
  // Next's useSearchParams is read-only (react-router's returned a
  // [params, setParams] pair), so clearing the param goes through the router.
  const params = useSearchParams();
  const router = useRouter();

  // Opened from a quick-action (?add=1): jump straight into "new appointment".
  useEffect(() => {
    if (params.get('add') === '1') {
      setCreating(today());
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

  function load() {
    api
      .get(`/calendar?start=${range.start}&end=${range.end}`)
      .then(setData)
      .catch(() => setData({ occurrences: [], tasks: [], birthdays: [] }));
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
    let ws, closed = false;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'os.event' && ['events', 'classes', 'tasks', 'medical'].includes(m.source)) {
          loadRef.current();
        }
      };
      ws.onclose = () => { if (!closed) setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; ws?.close(); };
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
      api.get(`/events/${o.source_id}`).then(setEditEvent);
    } else {
      setClassInfo(o);
    }
  }

  return (
    <section>
      <div className="page-head">
        <h1 className="page-title">Calendar</h1>
        <Button onClick={() => setCreating(cursor)}>
          ＋ Appointment
        </Button>
      </div>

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
          onDay={(d) => setCreating(d)}
          onOcc={openOcc}
        />
      ) : (
        <TimeGrid days={range.days} byDate={byDate} onDay={(d) => setCreating(d)} onOcc={openOcc} />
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
            date={creating}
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
            <p className="muted">Attendance: {classInfo.attendance_status}</p>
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

function MonthGrid({ cursor, byDate, onDay, onOcc }) {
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
          const extra = items.occ.length - shown.length + items.tasks.length;
          return (
            <div
              key={d}
              className={'month-cell' + (outside ? ' outside' : '') + (d === todayStr ? ' is-today' : '')}
              onClick={() => onDay(d)}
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
              {items.tasks.slice(0, 2).map((t) => (
                <div key={'t' + t.id} className={'chip chip-task prio-' + t.priority} title={t.title}>
                  ⚑ {t.title}
                </div>
              ))}
              {extra > 0 && <div className="chip-more">+{extra} more</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TimeGrid({ days, byDate, onDay, onOcc }) {
  const todayStr = today();
  const template = `54px repeat(${days.length}, minmax(0, 1fr))`;
  const gridHeight = HOUR_PX * (HOURS.length - 1);
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();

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
            <div key={d} className="ad-cell" onClick={() => onDay(d)}>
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
        <div className="tg-gutter">
          {HOURS.map((h) => (
            <div key={h} className="tg-hour" style={{ height: HOUR_PX }}>
              {hourLabel(h)}
            </div>
          ))}
        </div>
        {days.map((d) => {
          const items = (byDate[d]?.occ || []).filter((o) => o.start_time);
          return (
            <div
              key={d}
              className="tg-col"
              style={{ height: gridHeight }}
              onClick={() => onDay(d)}
            >
              {d === todayStr && nowMin >= START_HOUR * 60 && nowMin <= END_HOUR * 60 && (
                <div
                  className="now-line"
                  style={{ top: ((nowMin - START_HOUR * 60) / 60) * HOUR_PX }}
                />
              )}
              {items.map((o) => {
                const start = toMinutes(o.start_time);
                const end = o.end_time ? toMinutes(o.end_time) : start + 50;
                const top = Math.max(0, ((start - START_HOUR * 60) / 60) * HOUR_PX);
                const height = Math.max(20, ((end - start) / 60) * HOUR_PX);
                return (
                  <button
                    key={o.id}
                    className={`event-block block-${o.source_type} cat-${o.category || ''}`}
                    style={{ top, height }}
                    onClick={(e) => { e.stopPropagation(); onOcc(o); }}
                  >
                    <span className="eb-title">{o.title}</span>
                    <span className="eb-time">{fmtTime(o.start_time)}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
