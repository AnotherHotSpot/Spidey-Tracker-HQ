'use client';

import { useEffect, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';

// Last 8 weekly scores as a tiny inline sparkline.
function Sparkline({ values }) {
  const W = 120, H = 26, P = 2;
  const max = Math.max(...values, 1);
  const step = (W - P * 2) / Math.max(values.length - 1, 1);
  const pts = values.map((v, i) => {
    const x = P + i * step;
    const y = H - P - (v / max) * (H - P * 2);
    return [x, y];
  });
  const path = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const [lx, ly] = pts[pts.length - 1] || [0, 0];
  return (
    <svg className="pulse-spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <polyline points={path} fill="none" stroke="var(--accent)" strokeWidth="1.6" opacity="0.85" />
      <circle cx={lx} cy={ly} r="2.4" fill="var(--gold)" />
    </svg>
  );
}

/**
 * Glanceable productivity pulse. A bounded 0–100 Momentum Index (50 = your own
 * baseline) from a fast "acute" load vs a slow "chronic" one — fluid by
 * construction and impossible to explode or clip. Deep data lives in /insights.
 */
export default function ProductivityPulse() {
  const [s, setS] = useState(null);
  const router = useRouter();
  const nav = (to) => router.push(to);

  useEffect(() => {
    api.get('/productivity/summary').then(setS).catch(() => {});
  }, []);

  if (!s) return null;

  let big, cls, label = null, sub = 'vs. your baseline';
  if (s.status === 'ok') {
    big = String(s.index);
    label = s.label;
    // colour tracks the momentum band: climbing = gold, holding = neutral, easing = danger.
    cls = s.index >= 62 ? 'pos' : s.index >= 45 ? 'neutral' : 'neg';
  } else if (s.status === 'new_baseline') {
    big = 'Finding your baseline';
    cls = 'neutral small';
    sub = 'a few more days of activity';
  } else {
    big = 'No activity yet';
    cls = 'neutral small';
    sub = 'log something to start your pulse';
  }

  return (
    <Card className="pulse clickable" onClick={() => nav('/insights')} title="Open Insights">
      {/* was a <div className="panel-title"> — the codemod only rewrites <h2>,
          and this heading is a div. It reads as a heading, so it is one now. */}
      <CardTitleEmber>
        <span className="pt-label">Productivity</span>
        <span className="go">→</span>
      </CardTitleEmber>
      <div className="pulse-main">
        <span className="pulse-figure">
          <span className={`pulse-big ${cls}`}>{big}</span>
          {label && <span className="pulse-label">{label}</span>}
        </span>
        {s.spark?.some((v) => v > 0) && <Sparkline values={s.spark} />}
      </div>
      <div className="pulse-sub">
        {sub}
        {s.streak_days > 0 && (
          <span className="pulse-streak">🔥 {s.streak_days}-day streak</span>
        )}
      </div>
    </Card>
  );
}
