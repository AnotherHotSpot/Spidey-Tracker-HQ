import { cn } from '@/lib/utils';

// The ember budget/goal bar. Ported from legacy.css .bar / .bar-fill and its
// .warn/.over threshold variants.
//
// Not shadcn's Progress: this fill switches GRADIENT by threshold — ember when
// healthy, amber past 80%, red past 100% — which a single-color Progress track
// cannot express. And .bar-fill.warn/.over were compound selectors, the exact
// shape that silently died in the button pass, so folding them into one
// component (rather than two classes that must both be present) removes the
// hazard entirely.
//
// `pct` is clamped for width but the RAW value drives the colour, so a category
// at 130% still reads red while the bar caps at full.
//
// `tone` overrides the threshold when the colour is driven by something other
// than the fill percentage — Insights colours a goal amber when it is "behind"
// pace no matter how full the bar is.
const FILL = {
  ember: 'bg-[linear-gradient(90deg,var(--accent-2),var(--ember))]',
  warn: 'bg-[linear-gradient(90deg,#b9721f,var(--warn))]',
  over: 'bg-[linear-gradient(90deg,#9c1f1a,var(--danger))]',
};

export function Bar({ pct, tone, className }) {
  const width = Math.min(Math.max(pct, 0), 100);
  const key = tone ?? (pct >= 100 ? 'over' : pct >= 80 ? 'warn' : 'ember');
  const fill = FILL[key];
  return (
    <div className={cn('h-[7px] overflow-hidden rounded border border-border-soft bg-panel-2', className)}>
      <div className={cn('h-full', fill)} style={{ width: `${width}%` }} />
    </div>
  );
}
