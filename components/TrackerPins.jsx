// Spidey Tracker badge set — ORIGINAL SVG artwork in the style of the site's
// map-pin sprites (octagonal plates, ink outlines, spider / star glyphs).
// Nothing here is copied from spideytracker.com's assets; the palette matches
// the pins sampled off the live site (green/red/blue/white on #1e1e14 ink).

import { SpiderMarkPaths } from './spiderMark';

const PIN_FILLS = {
  green: { fill: '#52b375', hi: '#94c391' },
  red: { fill: '#ec5147', hi: '#feaca6' },
  blue: { fill: '#7ecff4', hi: '#abe8ff' },
  white: { fill: '#f2f2f2', hi: '#ffffff' },
  yellow: { fill: '#ffd988', hi: '#ffeec0' },
};

const INK = '#1e1e14';

function SpiderGlyph() {
  // Shared movie-emblem mark (spiderMark.jsx, 32-canvas) shrunk to sit inside
  // the 24-canvas octagon plate. The mark spans x [1.6,30.4] / y [1,30.6], so
  // scale 0.54 centres it in the plate's ~16-unit field. Re-derive this if
  // make-spider-mark.mjs changes the leg reach.
  return (
    <g fill={INK} transform="translate(3.36 3.47) scale(0.54)">
      <SpiderMarkPaths />
    </g>
  );
}

function StarGlyph() {
  return (
    <polygon
      points="12,6.2 13.65,10.73 18.47,10.9 14.66,13.87 16,18.5 12,15.8 8,18.5 9.34,13.87 5.53,10.9 10.35,10.73"
      fill={INK}
    />
  );
}

/**
 * Octagonal tracker pin — the site's sighting-badge look.
 * kind: 'spider' | 'star'; color: green | red | blue | white | yellow.
 */
export function PinBadge({ color = 'green', kind = 'spider', size = 16, className, title }) {
  const c = PIN_FILLS[color] || PIN_FILLS.green;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      <polygon points="7,1 17,1 23,7 23,17 17,23 7,23 1,17 1,7" fill={INK} />
      <polygon points="8,3 16,3 21,8 21,16 16,21 8,21 3,16 3,8" fill={c.fill} />
      {/* top-left plate shine, like the sprite highlights */}
      <polygon points="8,3 13,3 3,13 3,8" fill={c.hi} opacity="0.55" />
      {kind === 'star' ? <StarGlyph /> : <SpiderGlyph />}
    </svg>
  );
}

/** The Spidey eyes — the site's corner eyes-plate mark. */
export function SpideyEyes({ size = 16, className }) {
  return (
    <svg viewBox="0 0 28 14" width={size * 2} height={size} className={className} aria-hidden="true">
      <g stroke={INK} strokeWidth="1.6" strokeLinejoin="round">
        <path d="M2.2 10.6 C2.6 6.4 6 2.6 11.4 2.2 C12.6 5.8 12 9.6 9.4 11.6 C6.8 12.6 4 12 2.2 10.6 Z" fill="#ffffff" />
        <path d="M25.8 10.6 C25.4 6.4 22 2.6 16.6 2.2 C15.4 5.8 16 9.6 18.6 11.6 C21.2 12.6 24 12 25.8 10.6 Z" fill="#ffffff" />
      </g>
    </svg>
  );
}

/** Octagonal radar web — the site's bottom-corner web decoration. */
export function CornerWeb({ size = 150, className }) {
  const rings = [46, 33, 21, 10];
  const oct = (r) =>
    Array.from({ length: 8 }, (_, i) => {
      const a = (Math.PI / 4) * i - Math.PI / 8;
      return `${(50 + r * Math.cos(a)).toFixed(1)},${(50 + r * Math.sin(a)).toFixed(1)}`;
    }).join(' ');
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={className} aria-hidden="true">
      <g stroke="#a7e1ff" strokeWidth="1" fill="none" opacity="0.9">
        {rings.map((r) => (
          <polygon key={r} points={oct(r)} />
        ))}
        {Array.from({ length: 8 }, (_, i) => {
          const a = (Math.PI / 4) * i - Math.PI / 8;
          return (
            <line
              key={i}
              x1="50"
              y1="50"
              x2={(50 + 46 * Math.cos(a)).toFixed(1)}
              y2={(50 + 46 * Math.sin(a)).toFixed(1)}
            />
          );
        })}
        <circle cx="50" cy="50" r="2.6" fill="#a7e1ff" stroke="none" />
      </g>
    </svg>
  );
}
