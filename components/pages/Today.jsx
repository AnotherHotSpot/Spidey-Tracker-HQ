'use client';

import { useEffect, useState } from 'react';
import { Bar } from '@/components/ui/bar';
import {
  ArrowRight, MapPin,
  Sun, Moon, Cloud, CloudSun, CloudMoon, CloudFog,
  CloudDrizzle, CloudRain, CloudSnow, CloudLightning,
} from 'lucide-react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { fmtTime, money } from '@/lib/format';
import ProductivityPulse from '@/components/ProductivityPulse';

const CATEGORY_LABEL = { class: 'CLASS', event: 'EVENT' };

const NEWS_POLL_MS = 5 * 60 * 1000; // re-ask the server every 5 min (server caches 10)
const WEATHER_POLL_MS = 15 * 60 * 1000; // matches the server-side conditions cache

// WMO weather-interpretation code -> the lucide icon that matches it, day/night
// aware for the clear/partly-cloudy codes. Mirrors describeWeather() on the
// server (backend/lib/weather.js), which supplies the text label.
function weatherIcon(code, isDay) {
  if (code === 0) return isDay ? Sun : Moon;
  if (code === 1 || code === 2) return isDay ? CloudSun : CloudMoon;
  if (code === 3) return Cloud;
  if (code === 45 || code === 48) return CloudFog;
  if (code >= 51 && code <= 57) return CloudDrizzle;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return CloudRain;
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return CloudSnow;
  if (code >= 95) return CloudLightning;
  return Cloud;
}

// "3h ago" style relative stamp for headline rows.
function timeAgo(iso) {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// World headlines (server-cached RSS). Polls while mounted and refreshes when
// the tab regains focus, so new stories appear without a reload.
function NewsSection() {
  const [news, setNews] = useState(null); // null = loading, {items:[]} after
  useEffect(() => {
    let alive = true;
    const load = () =>
      api.get('/news').then((d) => { if (alive) setNews(d); }).catch(() => { if (alive) setNews((n) => n || { items: [] }); });
    load();
    const timer = setInterval(load, NEWS_POLL_MS);
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const items = news?.items || [];
  return (
    <Card className="news-card">
      <CardTitleEmber>
        <span className="pt-label">World news</span>
        {news?.fetched_at && (
          <span className="news-updated">updated {timeAgo(new Date(news.fetched_at).toISOString())}</span>
        )}
      </CardTitleEmber>
      {news === null ? (
        <p className="empty">Loading headlines…</p>
      ) : items.length === 0 ? (
        <p className="empty">No headlines right now — check your connection.</p>
      ) : (
        <>
        {/* Spidey Tracker marquee — headlines scroll the charcoal plate like the
            site's bottom ticker. The track holds the list twice so the -50%
            translate loops seamlessly; the full list below stays readable. */}
        <div className="tracker-ticker" aria-hidden="true">
          <span className="tt-track">
            {[...items, ...items].map((n, i) => (
              <span key={i}>{n.title}<span className="tt-sep">◆</span></span>
            ))}
          </span>
        </div>
        <ul className="list news-list">
          {items.map((n) => (
            <li key={n.link} className="row news-row">
              <span className="row-main">
                <a className="news-title" href={n.link} target="_blank" rel="noreferrer noopener">
                  {n.title}
                </a>
                <span className="row-sub news-meta">
                  <span className="news-source">{n.source}</span>
                  {n.published_at && <> · {timeAgo(n.published_at)}</>}
                </span>
                {n.summary && <span className="news-summary">{n.summary}</span>}
              </span>
            </li>
          ))}
        </ul>
        </>
      )}
    </Card>
  );
}

// Temperature + conditions icon for the top of the Today header. Tries the
// browser's precise location first (a one-time permission prompt), then falls
// back to the saved `weather_location` setting the server geocodes. Silent while
// loading or offline; when no location is known anywhere, it offers a quick link
// to set one. Re-reads on the same cadence as the server-side cache.
function WeatherWidget() {
  const [wx, setWx] = useState(null); // null = loading
  const router = useRouter();

  useEffect(() => {
    let alive = true;
    let query = ''; // set once geolocation resolves; reused by the poll
    const load = () =>
      api.get('/weather' + query)
        .then((d) => { if (alive) setWx(d); })
        .catch(() => { if (alive) setWx((w) => w || { available: false }); });

    let timer;
    const start = () => { load(); timer = setInterval(load, WEATHER_POLL_MS); };

    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => { query = `?lat=${pos.coords.latitude.toFixed(3)}&lon=${pos.coords.longitude.toFixed(3)}`; start(); },
        () => start(), // denied / unavailable — server uses the saved location
        { timeout: 8000, maximumAge: 30 * 60 * 1000 },
      );
    } else {
      start();
    }
    return () => { alive = false; clearInterval(timer); };
  }, []);

  if (wx === null) return null; // stay quiet until the first reading lands
  if (!wx.available) {
    if (!wx.needs_location) return null; // offline / transient — show nothing
    return (
      <button className="wx wx-set" onClick={() => router.push('/settings')} title="Set your weather location">
        <MapPin className="wx-icon" aria-hidden="true" />
        <span className="wx-sub">Set location</span>
      </button>
    );
  }

  const Icon = weatherIcon(wx.code, wx.is_day);
  const tip = [wx.label, wx.description, `feels ${wx.feels_like}°`].filter(Boolean).join(' · ');
  return (
    <div className="wx" title={tip}>
      <Icon className="wx-icon" aria-hidden="true" />
      <span className="wx-body">
        <span className="wx-temp">{wx.temp}°<span className="wx-unit">{wx.unit}</span></span>
        <span className="wx-sub">{wx.label || wx.description}</span>
      </span>
    </div>
  );
}

// A panel heading that (optionally) navigates to its full section.
//
// Built its className by concatenation, so the codemod (which matches string
// literals) correctly left it alone — and deleting .panel-title then stripped
// every Today heading back to plain sans. Caught by looking at the page, not by
// the computed-style check, which was asserting on the Card and never the title.
function SectionTitle({ children, to, count, warn }) {
  const router = useRouter();
  const nav = (to) => router.push(to);
  return (
    <CardTitleEmber
      className={to ? 'cursor-pointer' : undefined}
      onClick={to ? () => nav(to) : undefined}
    >
      <span className="pt-label">{children}</span>
      {count > 0 && <span className={'count' + (warn ? '' : ' count-neutral')}>{count}</span>}
      {to && <span className="go">→</span>}
    </CardTitleEmber>
  );
}

function EmptyCTA({ label, to }) {
  const router = useRouter();
  const nav = (to) => router.push(to);
  return (
    <button className="empty-cta" onClick={() => nav(to)}>
      ＋ {label}
    </button>
  );
}

export default function Today() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  // Separate from `error`: a failed ACTION must not replace the whole page.
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(null);
  const router = useRouter();
  const nav = (to) => router.push(to);

  function load() {
    api.get('/today').then(setData).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function mark(occId, status) {
    setBusy(occId + status);
    try {
      await api.post(`/attendance/${occId}`, { status });
      load();
    } catch (e) {
      // try/finally with no catch: a failed mark threw into an unhandled
      // rejection and the row simply didn't change, with no explanation.
      setActionError(e.message);
    } finally {
      setBusy(null);
    }
  }
  async function emailAction(id, action) {
    setBusy('e' + id);
    try {
      await api.post(`/email/queue/${id}/${action}`, {});
      load();
    } catch (e) {
      setActionError(e.message);
    } finally {
      setBusy(null);
    }
  }
  function sendEmail(q) {
    // Open the draft in the user's own mail app, then mark it sent.
    const mailto =
      `mailto:${encodeURIComponent(q.recipient || '')}` +
      `?subject=${encodeURIComponent(q.subject || '')}&body=${encodeURIComponent(q.body || '')}`;
    window.open(mailto);
    api.post(`/email/queue/${q.id}/send`, {}).then(load).catch((e) => setActionError(e.message));
  }
  async function toggleHabit(id) {
    setActionError(null);
    try {
      await api.post(`/habits/${id}/toggle`, {});
      load();
    } catch (e) {
      setActionError(e.message);
    }
  }

  if (error) return <Card className="text-destructive border-destructive">Failed to load: {error}</Card>;
  if (!data) return <Card className="text-muted-foreground">Loading…</Card>;
  const actionErrorBanner = actionError ? <div className="form-err">{actionError}</div> : null;

  const prettyDate = new Date(data.date + 'T00:00').toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric',
  });
  const pendingCount = data.pendingAttendance.length;
  const queue = data.emailQueue || [];
  const noData =
    !data.schedule.length && !data.tasks.dueToday.length && !data.tasks.overdue.length &&
    !data.habits.length && !data.budget.categories.length && !pendingCount && !queue.length &&
    !data.nextMeeting && !data.reconnect?.length && !data.birthdays?.length;

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Good day, {data.userName}</h1>
          <p className="page-sub">
            {prettyDate}
            {data.userName === 'there' && (
              <> · <span className="inline-link" onClick={() => nav('/settings')}>set your name</span></>
            )}
          </p>
        </div>
        <div className="head-aside">
          <WeatherWidget />
          {pendingCount > 0 && (
            <Badge>{pendingCount} attendance to confirm</Badge>
          )}
        </div>
      </div>

      {actionErrorBanner}

      {/* Quick actions ------------------------------------------------- */}
      <div className="quick-actions">
        <button className="qa-btn" onClick={() => nav('/calendar?add=1')}>＋ Appointment</button>
        <button className="qa-btn" onClick={() => nav('/tasks')}>＋ Task</button>
        <button className="qa-btn" onClick={() => nav('/classes?add=1')}>＋ Class</button>
        <button className="qa-btn" onClick={() => nav('/budget')}>＋ Transaction</button>
        <button className="qa-btn" onClick={() => nav('/goals')}>＋ Habit</button>
      </div>

      {data.nextMeeting && (
        <div className="next-meeting">
          <div className="nm-info">
            <span className="nm-label">▶ NEXT MEETING</span>
            <span className="nm-title">{data.nextMeeting.title}</span>
            <span className="nm-when">
              {data.nextMeeting.date === data.date ? 'Today' : data.nextMeeting.date}
              {data.nextMeeting.start_time ? ' · ' + fmtTime(data.nextMeeting.start_time) : ''}
            </span>
          </div>
          {/* asChild: this is a real link (opens the meeting in a new tab), so
              it must stay an <a> and carry the button's look, not become one. */}
          <Button asChild>
            <a href={data.nextMeeting.url} target="_blank" rel="noreferrer noopener">
              Join <ArrowRight className="size-4" />
            </a>
          </Button>
        </div>
      )}

      {noData && (
        <Card className="welcome">
          <CardTitleEmber>Welcome to HQ V1 🔥</CardTitleEmber>
          <p>Your dashboard is empty. Add your first items with the buttons above,
            or type into the command bar up top — e.g. <code>dentist thursday 2pm</code>,{' '}
            <code>cs class MWF 10-11</code>, <code>spent 14 on lunch</code>.</p>
          <p className="muted">Everything you add appears here on the Today view.</p>
        </Card>
      )}

      {/* today-masonry: cards pack upward in columns (legacy.css) so a short
          card never leaves a row-band hole under itself — the user-pointed
          "giant gap between the two tiles". Same cards, same 16px gutters. */}
      <div className="grid today-masonry">
        <NewsSection />
        <ProductivityPulse />
        {/* Schedule ------------------------------------------------- */}
        <Card>
          <SectionTitle to="/calendar">Today's schedule</SectionTitle>
          {data.schedule.length === 0 ? (
            <div className="empty-block">
              <p className="empty">Nothing scheduled today.</p>
              <EmptyCTA label="Add appointment" to="/calendar?add=1" />
            </div>
          ) : (
            <ul className="list">
              {data.schedule.map((o) => (
                <li key={o.id} className="row clickable" onClick={() => nav('/calendar')}>
                  <span className="time">{fmtTime(o.start_time)}</span>
                  <span className="row-main">
                    <span className="row-title">{o.title}</span>
                    {o.location && <span className="row-sub">{o.location}</span>}
                  </span>
                  <span className={`tag tag-${o.source_type}`}>
                    {CATEGORY_LABEL[o.source_type] || o.source_type}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* People: birthdays + reconnect nudges -------------------- */}
        {(data.birthdays?.length > 0 || data.reconnect?.length > 0) && (
          <Card>
            <SectionTitle to="/osiris">People</SectionTitle>
            <ul className="list">
              {data.birthdays?.map((b) => (
                <li key={'b' + b.id} className="row clickable" onClick={() => nav('/osiris')}>
                  <span className="row-main">
                    <span className="row-title">🎂 {b.name}</span>
                    <span className="row-sub">
                      {b.inDays === 0 ? 'Birthday today!' : `Birthday in ${b.inDays} day${b.inDays === 1 ? '' : 's'}`}
                    </span>
                  </span>
                </li>
              ))}
              {data.reconnect?.map((r) => (
                <li key={'r' + r.id} className="row clickable" onClick={() => nav('/osiris')}>
                  <span className="row-main">
                    <span className="row-title">{r.name}</span>
                    <span className="row-sub">Haven't talked in {r.days} days — reach out?</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {/* Pending attendance -------------------------------------- */}
        {pendingCount > 0 && (
          <Card>
            <SectionTitle count={pendingCount} warn>Pending attendance</SectionTitle>
            <ul className="list">
              {data.pendingAttendance.map((o) => (
                <li key={o.id} className="row">
                  <span className="row-main">
                    <span className="row-title">{o.title}</span>
                    <span className="row-sub">{o.date} · {fmtTime(o.end_time)}</span>
                  </span>
                  <span className="att-actions">
                    <Button variant="ghost" size="sm" disabled={busy === o.id + 'attended'} onClick={() => mark(o.id, 'attended')}>✓ Went</Button>
                    <Button variant="destructive" size="sm" disabled={busy === o.id + 'missed'} onClick={() => mark(o.id, 'missed')}>✕ Missed</Button>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {/* Email review queue -------------------------------------- */}
        {queue.length > 0 && (
          <Card>
            <SectionTitle count={queue.length}>Absence emails</SectionTitle>
            <ul className="list">
              {queue.map((q) => (
                <li key={q.id} className="row">
                  <span className="row-main">
                    <span className="row-title">{q.subject}</span>
                    <span className="row-sub">→ {q.recipient || '(no recipient)'}</span>
                  </span>
                  <span className="att-actions">
                    <Button size="sm" onClick={() => sendEmail(q)}>Send</Button>
                    <Button variant="ghost" size="sm" onClick={() => emailAction(q.id, 'cancel')}>Cancel</Button>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {/* Tasks ---------------------------------------------------- */}
        <Card>
          <SectionTitle to="/tasks">Tasks</SectionTitle>
          {data.tasks.overdue.length === 0 && data.tasks.dueToday.length === 0 ? (
            <div className="empty-block">
              <p className="empty">No tasks due.</p>
              <EmptyCTA label="Add a task" to="/tasks" />
            </div>
          ) : (
            <ul className="list">
              {data.tasks.overdue.map((t) => (
                <li key={`o${t.id}`} className="row clickable" onClick={() => nav('/tasks')}>
                  <span className={`prio prio-${t.priority}`} />
                  <span className="row-main">
                    <span className="row-title">{t.title}</span>
                    <span className="row-sub overdue">overdue · {t.due_date?.slice(0, 10)}</span>
                  </span>
                </li>
              ))}
              {data.tasks.dueToday.map((t) => (
                <li key={`d${t.id}`} className="row clickable" onClick={() => nav('/tasks')}>
                  <span className={`prio prio-${t.priority}`} />
                  <span className="row-main">
                    <span className="row-title">{t.title}</span>
                    <span className="row-sub">due today</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Budget --------------------------------------------------- */}
        <Card>
          <SectionTitle to="/budget">Budget · {data.budget.month}</SectionTitle>
          {data.budget.categories.length === 0 && data.budget.income === 0 && data.budget.spent === 0 ? (
            <div className="empty-block">
              <p className="empty">No budget yet.</p>
              <EmptyCTA label="Set up budgets" to="/budget" />
            </div>
          ) : (
            <>
              <div className="budget-summary">
                <div>
                  <span className="stat-label">Income</span>
                  <span className="stat-val pos">{money(data.budget.income)}</span>
                </div>
                <div>
                  <span className="stat-label">Spent</span>
                  <span className="stat-val">{money(data.budget.spent)}</span>
                </div>
                <div>
                  <span className="stat-label">Net</span>
                  <span className={`stat-val ${data.budget.net >= 0 ? 'pos' : 'neg'}`}>{money(data.budget.net)}</span>
                </div>
              </div>
              {data.budget.categories.map((c) => (
                <div key={c.category} className="bar-row">
                  <div className="bar-head">
                    <span>{c.category}</span>
                    <span className="muted">{money(c.spent)} / {money(c.limit_amount)}</span>
                  </div>
                  <Bar pct={c.pct} />
                </div>
              ))}
            </>
          )}
        </Card>

        {/* Habits --------------------------------------------------- */}
        <Card>
          <SectionTitle to="/habits">Habits today</SectionTitle>
          {data.habits.length === 0 ? (
            <div className="empty-block">
              <p className="empty">No habits yet.</p>
              <EmptyCTA label="Add a habit" to="/habits" />
            </div>
          ) : (
            <ul className="habit-list">
              {data.habits.map((h) => (
                <li key={h.id} className="habit clickable" onClick={() => toggleHabit(h.id)} title="Toggle today">
                  <span className={'check' + (h.done ? ' done' : '')}>{h.done ? '✓' : ''}</span>
                  {h.name}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </section>
  );
}
