'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Bar } from '@/components/ui/bar';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { money } from '@/lib/format';

const SOURCE_COLORS = {
  tasks: '#ff4655', classes: '#96e0f7', projects: '#b14aed', medical: '#ff7d9c',
  budget: '#4ac6ed', habits: '#41d98c', events: '#96e0f7', manual: '#b28a7b',
};
const srcColor = (s) => SOURCE_COLORS[s] || '#b28a7b';

function periodLabel(period, start) {
  const d = new Date(start + 'T00:00');
  if (period === 'week') return `${d.getMonth() + 1}/${d.getDate()}`;
  if (period === 'month') return d.toLocaleDateString(undefined, { month: 'short' });
  return String(d.getFullYear());
}

// ---- score-over-time bar chart (hand-rolled SVG) ------------------------
function TrendChart({ period, data }) {
  const W = 640, H = 150, PAD = 4, LBL = 16;
  const max = Math.max(...data.map((d) => d.score), 1);
  const bw = (W - PAD * 2) / data.length;
  return (
    <svg className="ins-chart" viewBox={`0 0 ${W} ${H + LBL}`} preserveAspectRatio="none" role="img">
      {data.map((d, i) => {
        const h = Math.max(2, (d.score / max) * (H - PAD * 2));
        const x = PAD + i * bw;
        return (
          <g key={d.period_start}>
            <rect
              x={x + bw * 0.12} y={H - PAD - h} width={bw * 0.76} height={h} rx="3"
              fill={d.current ? 'url(#ins-grad)' : 'rgba(255,70,85,0.35)'}
              stroke={d.current ? 'var(--gold)' : 'none'} strokeWidth={d.current ? 1 : 0}
              strokeDasharray={d.current ? '4 3' : 'none'}
            >
              <title>{`${d.period_start} → ${d.period_end}: ${d.score} (${d.event_count} events)${d.current ? ' — in progress' : ''}`}</title>
            </rect>
            <text x={x + bw / 2} y={H + LBL - 4} textAnchor="middle" className="ins-lbl">
              {periodLabel(period, d.period_start)}
            </text>
          </g>
        );
      })}
      <defs>
        <linearGradient id="ins-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#96e0f7" />
          <stop offset="1" stopColor="#ff4655" />
        </linearGradient>
      </defs>
    </svg>
  );
}

// ---- source breakdown: stacked bar + legend ------------------------------
function SourceBreakdown({ bySource, total }) {
  const entries = Object.entries(bySource).sort((a, b) => b[1].score - a[1].score);
  if (!entries.length) return <p className="empty">No activity in this period.</p>;
  return (
    <>
      <div className="stack-bar">
        {entries.map(([src, v]) => (
          <div
            key={src}
            className="stack-seg"
            style={{ width: `${(v.score / Math.max(total, 0.001)) * 100}%`, background: srcColor(src) }}
            title={`${src}: ${v.score} (${v.count} events)`}
          />
        ))}
      </div>
      <ul className="src-legend">
        {entries.map(([src, v]) => (
          <li key={src}>
            <span className="ml-dot" style={{ background: srcColor(src) }} />
            <span className="src-name">{src}</span>
            <span className="src-val">{v.score} pts · {v.count} events</span>
            <span className="src-pct">{Math.round((v.score / Math.max(total, 0.001)) * 100)}%</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const PACE_LABEL = { met: '✓ met', ahead: '▲ ahead', on_track: '● on track', behind: '▼ behind' };

// ---- This week (was the standalone /review page) -------------------------
// Folded in for v0.127.0. Insights and Weekly Review were both "look back at
// your numbers", differing only in window — one a rolling 12 periods, one the
// last 7 days. Two sidebar entries for that is one too many, so the review is
// now a mode of this page rather than a destination of its own.
function WeeklyReview() {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    // Was a bare .then(): a failed fetch left the page on "Loading…" forever.
    api.get('/review').then(setR).catch((e) => setErr(e.message));
  }, []);
  if (err) return <Card className="text-destructive border-destructive">Couldn’t load the review — {err}</Card>;
  if (!r) return <Card className="text-muted-foreground">Loading…</Card>;

  const budgetPct = r.spending.budgetTotal
    ? Math.round((r.spending.monthSpent / r.spending.budgetTotal) * 100)
    : null;

  return (
    <>
      <p className="page-sub" style={{ marginBottom: 12 }}>{r.start} → {r.end}</p>
      <div className="grid">
        <Card>
          <CardTitleEmber>Class attendance</CardTitleEmber>
          <div className="big-stat">{r.attendance.rate == null ? '—' : r.attendance.rate + '%'}</div>
          <p className="muted">
            {r.attendance.attended} attended · {r.attendance.missed} missed · {r.attendance.pending} pending
          </p>
          {/* Appointments used to be folded into the number above, so a missed
              dentist visit dented what reads as a coursework figure. */}
          {r.appointments && (r.appointments.attended + r.appointments.missed + r.appointments.pending) > 0 && (
            <p className="row-sub">
              Appointments: {r.appointments.attended} kept · {r.appointments.missed} missed
            </p>
          )}
        </Card>

        <Card>
          <CardTitleEmber>Spending</CardTitleEmber>
          <div className="big-stat">{money(r.spending.weekSpent)}</div>
          <p className="muted">this week</p>
          {budgetPct == null ? (
            <p className="muted" style={{ marginTop: 6 }}>
              {money(r.spending.monthSpent)} this month · no budgets set
            </p>
          ) : (
            <>
              <Bar pct={budgetPct} className="mt-2.5" />
              <p className="muted" style={{ marginTop: 6 }}>
                {money(r.spending.monthSpent)} / {money(r.spending.budgetTotal)} this month ({budgetPct}%)
              </p>
            </>
          )}
        </Card>

        <Card>
          <CardTitleEmber>Tasks</CardTitleEmber>
          <div className="big-stat">{r.tasks.completed}</div>
          <p className="muted">completed this week</p>
          {r.tasks.overdueOpen > 0 && <p className="row-sub overdue">{r.tasks.overdueOpen} still overdue</p>}
        </Card>

        <Card>
          <CardTitleEmber>Habits held</CardTitleEmber>
          {r.habits.length === 0 ? (
            <p className="empty">No habits tracked — <Link href="/goals" className="inline-link">start one →</Link></p>
          ) : (
            <ul className="list">
              {r.habits.map((h) => (
                <li key={h.name} className="row">
                  <span className="row-main"><span className="row-title">{h.name}</span></span>
                  <span className="habit-score">{h.days}/7</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

export default function Insights() {
  const [mode, setMode] = useState('trends'); // 'trends' | 'review'
  const [period, setPeriod] = useState('week');
  const [trend, setTrend] = useState([]);
  const [bd, setBd] = useState(null);
  const [goals, setGoals] = useState([]);
  const [projects, setProjects] = useState([]);
  const [feed, setFeed] = useState({ total: 0, events: [] });
  const [feedSrc, setFeedSrc] = useState('');
  const [feedPage, setFeedPage] = useState(0);
  const [projForm, setProjForm] = useState({ name: '' });
  const [err, setErr] = useState(null);
  const PAGE = 50;

  // Every one of these swallowed its error, so a failed fetch rendered as an
  // empty chart / empty list — indistinguishable from genuinely having no data.
  const fail = (e) => setErr(e.message);

  function loadPeriod() {
    api.get(`/productivity/trends?period=${period}&limit=12`).then(setTrend).catch(fail);
    api.get(`/productivity/breakdown?period=${period}`).then(setBd).catch(fail);
  }
  function loadGoals() { api.get('/productivity/goals').then(setGoals).catch(fail); }
  function loadProjects() { api.get('/productivity/projects').then(setProjects).catch(fail); }
  function loadFeed() {
    const q = new URLSearchParams({ limit: PAGE, offset: feedPage * PAGE });
    if (feedSrc) q.set('source', feedSrc);
    api.get(`/productivity/events?${q}`).then(setFeed).catch(fail);
  }

  useEffect(loadPeriod, [period]);
  useEffect(() => { loadGoals(); loadProjects(); }, []);
  useEffect(loadFeed, [feedSrc, feedPage]);

  // Bare awaits before this: a failed mutation threw into an unhandled
  // rejection and the UI just never changed.
  async function addProject() {
    if (!projForm.name.trim()) return;
    setErr(null);
    try {
      await api.post('/productivity/projects', { name: projForm.name.trim() });
      setProjForm({ name: '' });
      loadProjects(); loadFeed();
    } catch (e) { fail(e); }
  }
  async function setProjectStatus(id, status) {
    setErr(null);
    try {
      await api.patch(`/productivity/projects/${id}`, { status });
      loadProjects(); loadFeed(); loadPeriod();
    } catch (e) { fail(e); }
  }
  async function delProject(id) {
    if (!confirm('Delete this project? Its logged activity is removed from the score.')) return;
    setErr(null);
    try {
      await api.del(`/productivity/projects/${id}`);
      loadProjects(); loadFeed();
    } catch (e) { fail(e); }
  }

  const pages = Math.max(1, Math.ceil(feed.total / PAGE));
  const activeGoals = useMemo(() => goals.filter((g) => g.status === 'active'), [goals]);

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Insights</h1>
          <p className="page-sub">Where your effort actually goes — auto-logged, nothing to enter</p>
        </div>
        <div className="att-actions">
          <div className="view-switch">
            <button className={'vs-btn' + (mode === 'trends' ? ' on' : '')} onClick={() => setMode('trends')}>Trends</button>
            <button className={'vs-btn' + (mode === 'review' ? ' on' : '')} onClick={() => setMode('review')}>This week</button>
          </div>
          {mode === 'trends' && (
            <div className="view-switch">
              {['week', 'month', 'year'].map((p) => (
                <button key={p} className={'vs-btn' + (period === p ? ' on' : '')} onClick={() => setPeriod(p)}>
                  {p[0].toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {err && <div className="form-err">{err}</div>}

      {mode === 'review' ? <WeeklyReview /> : (
      <>

      {/* Score over time -------------------------------------------------- */}
      <Card>
        <CardTitleEmber>Score — last 12 {period}s</CardTitleEmber>
        {trend.length ? <TrendChart period={period} data={trend} /> : (
          <p className="empty">{err ? 'Couldn’t load the trend.' : 'No data yet.'}</p>
        )}
      </Card>

      <div className="grid" style={{ marginTop: 16 }}>
        {/* Source breakdown ----------------------------------------------- */}
        <Card>
          <CardTitleEmber>
            This {period} by source
            {bd && <span className="count count-neutral">{bd.score} pts</span>}
          </CardTitleEmber>
          {bd && <SourceBreakdown bySource={bd.by_source} total={bd.score} />}
          {bd?.by_project?.length > 0 && (
            <>
              <div className="form-section">By project</div>
              <ul className="src-legend">
                {bd.by_project.map((p) => (
                  <li key={p.project_id}>
                    <span className="ml-dot" style={{ background: '#b14aed' }} />
                    <span className="src-name">{p.name}</span>
                    <span className="src-val">{p.score} pts · {p.count} events</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        {/* Goals — at-a-glance summary; the full page lives at /goals -------- */}
        <Card>
          <CardTitleEmber>
            Goals
            <Link href="/goals" className="card-link">Manage goals →</Link>
          </CardTitleEmber>
          {activeGoals.length === 0 ? (
            <p className="empty">No active goals — <Link href="/goals" className="inline-link">set one up →</Link></p>
          ) : (
            activeGoals.slice(0, 6).map((g) => (
              <Link key={g.id} href="/goals" className="goal-sum">
                <div className="bar-head">
                  <span>
                    {g.title}
                    <span className={`pace-chip ${g.pace_status}`}>{PACE_LABEL[g.pace_status]}</span>
                  </span>
                  <span className="muted mono-sm">{g.current} / {g.target_value} · {g.days_remaining}d</span>
                </div>
                <Bar pct={g.progress_pct} tone={g.pace_status === 'behind' ? 'warn' : 'ember'} />
              </Link>
            ))
          )}
          {activeGoals.length > 6 && (
            <Link href="/goals" className="inline-link">+{activeGoals.length - 6} more →</Link>
          )}
        </Card>

        {/* Projects ----------------------------------------------------------- */}
        <Card>
          <CardTitleEmber>Projects</CardTitleEmber>
          <div className="task-add">
            <Input
              className="flex-1 min-w-0"
              placeholder="New project — e.g. HQ v2, cert prep…"
              value={projForm.name}
              onChange={(e) => setProjForm({ name: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && addProject()}
            />
            <Button size="sm" onClick={addProject}>Add</Button>
          </div>
          {projects.length === 0 && <p className="empty">No projects yet. Shipping one is the biggest score win there is.</p>}
          {projects.map((p) => (
            <div key={p.id} className={'proj-row' + (p.stale ? ' is-stale' : '')}>
              <div className="proj-main">
                <span className="proj-name">
                  {p.name}
                  {p.stale && <span className="stale-badge" title={`No activity in ${p.days_since_activity} days`}>STALE</span>}
                </span>
                <span className="proj-sub mono-sm">
                  {p.event_count} events
                  {p.last_activity ? ` · last ${p.last_activity.slice(0, 10)}` : ' · no activity yet'}
                  {p.days_since_activity != null && ` · ${p.days_since_activity}d ago`}
                </span>
              </div>
              <Select value={p.status} onValueChange={(v) => setProjectStatus(p.id, v)}>
                <SelectTrigger
                  className={'w-fit text-[12px] ' + (p.status === 'shipped' ? 'text-[#41d98c]' : p.status === 'abandoned' ? 'text-muted-foreground' : '')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">active</SelectItem>
                  <SelectItem value="paused">paused</SelectItem>
                  <SelectItem value="shipped">shipped 🚀</SelectItem>
                  <SelectItem value="abandoned">abandoned</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="ghost" size="sm" onClick={() => delProject(p.id)}>✕</Button>
            </div>
          ))}
        </Card>
      </div>

      {/* Raw event feed ------------------------------------------------------ */}
      <Card style={{ marginTop: 16 }}>
        <CardTitleEmber>
          Event feed <span className="count count-neutral">{feed.total}</span>
        </CardTitleEmber>
        <div className="feed-controls">
          <Select value={feedSrc || '__all'}
            onValueChange={(v) => { setFeedSrc(v === '__all' ? '' : v); setFeedPage(0); }}>
            <SelectTrigger className="w-fit"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__all">All sources</SelectItem>
              {Object.keys(SOURCE_COLORS).map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </SelectContent>
          </Select>
          <span className="spacer" />
          <span className="mono-sm muted">page {feedPage + 1} / {pages}</span>
          <Button variant="ghost" size="sm" disabled={feedPage === 0} onClick={() => setFeedPage(feedPage - 1)}>‹ newer</Button>
          <Button variant="ghost" size="sm" disabled={feedPage>= pages - 1} onClick={() => setFeedPage(feedPage + 1)}>older ›</Button>
        </div>
        {feed.events.length === 0 ? (
          <p className="empty">No events — do literally anything in HQ and it shows up here.</p>
        ) : (
          <table className="tx-table">
            <thead>
              <tr><th>When</th><th>Source</th><th>Event</th><th className="right">Weight</th><th className="right">Minutes</th></tr>
            </thead>
            <tbody>
              {feed.events.map((e) => (
                <tr key={e.id}>
                  <td className="mono">{e.occurred_at?.slice(0, 16)}</td>
                  <td><span className="ml-dot" style={{ background: srcColor(e.source), marginRight: 6 }} />{e.source}</td>
                  <td className="muted">{e.event_type}</td>
                  <td className="right mono">{e.weight}</td>
                  <td className="right mono muted">{e.duration_minutes ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      </>
      )}
    </section>
  );
}
