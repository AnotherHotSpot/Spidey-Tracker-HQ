'use client';

// The Internships board — the Summer 2027 cybersecurity application campaign.
//
// 25 researched targets (seeded in backend/lib/internships.js), grouped by
// company-quality tier, each with a checkbox and a link straight to the apply
// page. Checking one off records applied_at and emits an os_event so Jarvis
// knows. When the LAST one is checked, the room gets confetti — after that the
// banner stays (the confetti replays only on the moment of completion, not on
// every visit, so the celebration keeps meaning something).
import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Bar } from '@/components/ui/bar';
import { Checkbox } from '@/components/ui/checkbox';
import { api } from '@/lib/api';

const TIERS = [
  { id: 'S', label: 'S — Elite pay, elite name', sub: '$60–175/hr · the résumé-makers' },
  { id: 'A', label: 'A — Big-tech security orgs', sub: '$45–70/hr · world-class teams, huge intakes' },
  { id: 'B', label: 'B — Finance cyber & security vendors', sub: '$40–65/hr · dedicated programs, high conversion' },
];

// Personal-fit chip colour: S burns ember (apply first), C is the long shot.
const FIT_TONE = {
  S: 'text-[var(--ember)] border-[var(--ember)]',
  A: 'text-amber-300 border-amber-300/60',
  B: 'text-muted-foreground border-border',
  C: 'text-muted-foreground/60 border-border',
};

// ---- confetti ---------------------------------------------------------------
// Hand-rolled on a fixed canvas: HQ is offline-first, so no confetti CDN. Ember
// palette plus festive brights; ~4s and the canvas removes itself. Skipped
// entirely under prefers-reduced-motion.
function fireConfetti(canvas) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  ctx.scale(dpr, dpr);

  const COLORS = ['#96e0f7', '#ff4655', '#e11f2f', '#e6ecff', '#7dd3fc', '#86efac', '#f9a8d4'];
  const bits = Array.from({ length: 220 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.6,
    y: innerHeight + 10,
    vx: (Math.random() - 0.5) * 9,
    vy: -(9 + Math.random() * 10),
    w: 5 + Math.random() * 6,
    h: 8 + Math.random() * 8,
    rot: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    color: COLORS[(Math.random() * COLORS.length) | 0],
    delay: Math.random() * 40,
  }));

  let frame = 0;
  let raf;
  const tick = () => {
    frame++;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    let alive = false;
    for (const b of bits) {
      if (frame < b.delay) { alive = true; continue; }
      b.vy += 0.22;               // gravity
      b.vx *= 0.992;              // drag
      b.x += b.vx;
      b.y += b.vy;
      b.rot += b.vr;
      if (b.y < innerHeight + 30) alive = true;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.fillStyle = b.color;
      ctx.globalAlpha = Math.max(0, Math.min(1, 2.5 - frame / 120));
      ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      ctx.restore();
    }
    if (alive && frame < 300) raf = requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, innerWidth, innerHeight);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

export default function Internships() {
  const [data, setData] = useState(null);
  const [celebrating, setCelebrating] = useState(false);
  const [err, setErr] = useState(null);
  const canvasRef = useRef(null);
  const cleanupRef = useRef(null);

  useEffect(() => {
    // Was a bare .then(): a failed load left `data` null forever, which renders
    // a lone "Internships" heading and nothing else — no list, no explanation.
    api.get('/internships').then(setData).catch((e) => setErr(e.message));
    return () => cleanupRef.current?.();
  }, []);

  async function toggle(row, checked) {
    setErr(null);
    let next;
    try {
      next = await api.patch(`/internships/${row.id}`, { applied: checked });
    } catch (e) {
      // The checkbox snaps back when `data` doesn't change; say why.
      setErr(e.message);
      return;
    }
    // Fire the party exactly on the transition into "all done".
    const wasDone = data.appliedCount === data.total;
    const isDone = next.appliedCount === next.total;
    setData(next);
    if (isDone && !wasDone && checked) {
      setCelebrating(true);
      if (canvasRef.current) cleanupRef.current = fireConfetti(canvasRef.current);
      setTimeout(() => setCelebrating(false), 6000);
    }
  }

  if (err && !data) {
    return <div className="page-head"><h1>Internships</h1><p className="form-err">{err}</p></div>;
  }
  if (!data) return <div className="page-head"><h1>Internships</h1></div>;

  const { internships, total, appliedCount } = data;
  const done = total > 0 && appliedCount === total;
  // Guarded: an empty board made this NaN, which reaches the progress Bar.
  const pct = total > 0 ? (appliedCount / total) * 100 : 0;

  return (
    <div>
      {/* confetti layer — above everything, never intercepts clicks */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none fixed inset-0 z-50"
        style={{ width: '100vw', height: '100vh' }}
        aria-hidden="true"
      />

      <div className="page-head">
        <h1>Internships</h1>
        <span className="text-sm text-muted-foreground">Summer 2027 · cybersecurity campaign</span>
      </div>

      {/* progress */}
      <Card className="mb-4 p-4">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-sm">
            <strong>{appliedCount}</strong> of <strong>{total}</strong> applications submitted
          </span>
          <span className="text-xs text-muted-foreground">
            {done ? 'campaign complete' : `${total - appliedCount} to go`}
          </span>
        </div>
        <Bar pct={pct} tone={done ? 'ember' : undefined} />
      </Card>

      {/* the banner earns its place only once everything is in */}
      {done && (
        <Card className={'mb-4 border-[var(--ember)] p-5 text-center' + (celebrating ? ' animate-pulse' : '')}>
          <div className="text-2xl font-semibold">🎉 Mission complete</div>
          <p className="mt-1 text-sm text-muted-foreground">
            All {total} internship applications are in. You did the work — now we just wait for the emails. 📬
          </p>
        </Card>
      )}

      {TIERS.map((t) => {
        const rows = internships.filter((r) => r.tier === t.id);
        if (!rows.length) return null;
        return (
          <section key={t.id} className="mb-5">
            <div className="mb-2 flex items-baseline gap-3">
              <h2 className="text-lg font-semibold">{t.label}</h2>
              <span className="text-xs text-muted-foreground">{t.sub}</span>
            </div>
            <div className="flex flex-col gap-2">
              {rows.map((r) => (
                <Card key={r.id} className={'flex items-center gap-3 p-3' + (r.applied ? ' opacity-60' : '')}>
                  <Checkbox
                    checked={r.applied}
                    onCheckedChange={(v) => toggle(r, v === true)}
                    aria-label={`Applied to ${r.company}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className={'font-medium' + (r.applied ? ' line-through' : '')}>{r.company}</span>
                      <span className="text-xs text-muted-foreground">{r.role}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      <span className="text-[var(--accent-2)]">{r.pay}</span>
                      <span>{r.window}</span>
                      <span className="hidden sm:inline">{r.location}</span>
                      {r.applied && r.applied_at && <span>✓ applied {r.applied_at.slice(0, 10)}</span>}
                    </div>
                  </div>
                  <span
                    className={
                      'shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ' +
                      (FIT_TONE[r.fit] || FIT_TONE.B)
                    }
                    title="Personal-fit tier — how directly your résumé maps onto this loop"
                  >
                    Fit {r.fit}
                  </span>
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 rounded border border-border px-2.5 py-1 text-xs hover:border-[var(--ember)] hover:text-[var(--ember)]"
                  >
                    Apply ↗
                  </a>
                </Card>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
