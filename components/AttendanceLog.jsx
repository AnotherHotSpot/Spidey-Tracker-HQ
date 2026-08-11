'use client';

// The per-class attendance record: every meeting of the term, newest first,
// each one settable to went / missed / excused. Clicking the status a meeting
// already has clears it again (back to 'pending' for a meeting that has
// happened, 'upcoming' for one that hasn't), because the whole point of a
// hand-kept record is being able to fix a mis-tap.
//
// Marking goes through POST /api/attendance/:occurrenceId — the same endpoint
// Today's pending panel uses — so absence emails, the productivity auto-log
// and os_events all behave identically no matter where the click came from.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { fmtTime, WEEK, MONTHS, parseYmd, ymd } from '@/lib/format';

const STATUSES = [
  { key: 'attended', label: '✓ Went', variant: 'default' },
  { key: 'missed', label: '✕ Missed', variant: 'destructive' },
  { key: 'excused', label: '⊘ Excused', variant: 'secondary' },
];

function fmtDay(d) {
  const dt = parseYmd(d);
  return `${WEEK[dt.getDay()]} · ${MONTHS[dt.getMonth()].slice(0, 3)} ${dt.getDate()}`;
}

export default function AttendanceLog({ cls, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [markError, setMarkError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [showUpcoming, setShowUpcoming] = useState(false);
  const today = ymd(new Date());

  const load = useCallback(
    () =>
      api
        .get(`/classes/${cls.id}/attendance`)
        .then((d) => {
          setData(d);
          // A term that hasn't started yet has nothing in the past to show, and
          // an empty panel reads as "broken" — fall back to the schedule.
          if (!d.occurrences.some((o) => o.date <= today)) setShowUpcoming(true);
        })
        .catch((e) => setError(e.message)),
    [cls.id, today]
  );
  useEffect(() => {
    load();
  }, [load]);

  async function mark(occ, status) {
    const next =
      occ.attendance_status === status ? (occ.date <= today ? 'pending' : 'upcoming') : status;
    setBusy(occ.id);
    try {
      await api.post(`/attendance/${occ.id}`, { status: next });
      await load();
      onChanged?.();
    } catch (e) {
      setMarkError(e.message);
    } finally {
      setBusy(null);
    }
  }

  // Only a failed LOAD has nothing to show. A failed mark used to replace the
  // whole record with an error line, throwing away the term you were reading.
  if (error && !data) return <p className="error">Failed: {error}</p>;
  if (!data) return <p className="class-sub">Loading…</p>;

  const { summary, occurrences } = data;
  const rows = showUpcoming ? occurrences : occurrences.filter((o) => o.date <= today);
  const upcomingCount = occurrences.length - occurrences.filter((o) => o.date <= today).length;

  return (
    <div className="att-panel">
      {markError && <div className="form-err">{markError}</div>}
      <div className="att-summary">
        <span className="att-rate">{summary.rate === null ? '—' : `${summary.rate}%`}</span>
        <span className="att-summary-sub">
          {summary.attended} attended · {summary.missed} missed
          {summary.excused > 0 && ` · ${summary.excused} excused`}
          {summary.held > 0 && ` · ${summary.held} of ${summary.total} meetings recorded`}
        </span>
      </div>

      {upcomingCount > 0 && (
        <div className="att-toggle">
          <Button variant="ghost" size="sm" onClick={() => setShowUpcoming((v) => !v)}>
            {showUpcoming ? 'Hide upcoming' : `Show ${upcomingCount} upcoming`}
          </Button>
        </div>
      )}

      {rows.length === 0 && <p className="class-sub">No meetings yet.</p>}

      <ul className="att-log">
        {rows.map((o) => (
          <li key={o.id} className={'att-row' + (o.date === today ? ' is-today' : '')}>
            <span className="att-when">
              <span className="att-date">
                {fmtDay(o.date)}
                {o.date === today && <em className="att-today-tag">today</em>}
              </span>
              {(o.start_time || o.end_time) && (
                <span className="class-sub">
                  {fmtTime(o.start_time)}–{fmtTime(o.end_time)}
                </span>
              )}
            </span>
            <span className="att-actions">
              {STATUSES.map((s) => (
                <Button
                  key={s.key}
                  size="sm"
                  variant={o.attendance_status === s.key ? s.variant : 'ghost'}
                  disabled={busy === o.id}
                  aria-pressed={o.attendance_status === s.key}
                  onClick={() => mark(o, s.key)}
                >
                  {s.label}
                </Button>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
