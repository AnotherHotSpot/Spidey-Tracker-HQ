// The HQ spider mark — ORIGINAL vector art in the style of the classic
// Spider-Man movie chest emblem (elongated tapered legs, narrow teardrop
// abdomen). Nothing here is traced or copied from Sony's assets; the tapered
// leg outlines were generated from hand-placed bezier centerlines by
// scripts/make-spider-mark.mjs — tweak the centerlines there and re-run it,
// don't edit these point lists by hand.
//
// Single source of truth for every spider logo in the app:
//   • sidebar brand + favicon (app/(app)/layout.jsx, app/layout.jsx)
//   • voice push-to-talk emblem (components/os/VoiceOrb.jsx)
//   • tracker pin badges (components/TrackerPins.jsx)
//   • Spidey Map header (components/osiris/OsirisConsole.tsx)
// No 'use client' directive on purpose — server and client components both
// import it. Fill is inherited from the parent <g>/<svg>, never set here.

export const SPIDER_MARK = {
  viewBox: '0 0 32 32',
  // 8 tapered legs + 2 fangs, as closed filled outlines
  legs: [
    'M16.2 9.2 L16 8.4 L15.7 7.7 L15.5 7 L15.2 6.3 L14.8 5.6 L14.5 5 L14.1 4.4 L13.7 3.8 L13.3 3.3 L12.9 2.8 L12.5 2.3 L12.1 1.8 L11.7 1.4 L11.2 1 L11.2 1 L11.4 1.6 L11.6 2.1 L11.8 2.7 L12 3.3 L12.3 3.9 L12.5 4.5 L12.8 5.1 L13 5.7 L13.3 6.3 L13.5 7 L13.8 7.6 L14 8.3 L14.2 9 L14.4 9.6 Z',
    'M15 9.4 L14.1 9.2 L13.2 9 L12.2 8.8 L11.3 8.6 L10.3 8.4 L9.3 8.1 L8.4 7.8 L7.4 7.5 L6.4 7.2 L5.5 6.8 L4.5 6.3 L3.5 5.8 L2.6 5.2 L1.6 4.6 L1.6 4.6 L2.4 5.5 L3.2 6.3 L4.1 7 L5 7.7 L5.9 8.3 L6.9 8.8 L7.9 9.2 L8.9 9.6 L9.8 10 L10.8 10.3 L11.8 10.6 L12.8 10.8 L13.7 11 L14.6 11.2 Z',
    'M14.6 10.8 L13.3 10.8 L12.1 10.9 L10.9 11.1 L9.7 11.4 L8.6 11.8 L7.5 12.4 L6.5 13 L5.5 13.7 L4.7 14.6 L4 15.6 L3.4 16.8 L2.9 18.1 L2.6 19.5 L2.4 21 L2.4 21 L2.9 19.5 L3.4 18.3 L4.1 17.2 L4.8 16.2 L5.5 15.4 L6.4 14.8 L7.2 14.2 L8.2 13.8 L9.1 13.4 L10.2 13.1 L11.2 12.9 L12.3 12.8 L13.5 12.7 L14.6 12.6 Z',
    'M14.4 12.2 L13.7 13 L13.1 13.8 L12.5 14.7 L11.8 15.7 L11.2 16.7 L10.6 17.8 L10.1 19 L9.5 20.3 L9 21.7 L8.6 23.2 L8.1 24.8 L7.8 26.6 L7.4 28.5 L7.2 30.6 L7.2 30.6 L7.8 28.6 L8.3 26.7 L8.9 25 L9.5 23.5 L10.1 22.1 L10.8 20.8 L11.4 19.6 L12 18.6 L12.7 17.6 L13.3 16.6 L14 15.8 L14.6 15 L15.2 14.2 L15.8 13.4 Z',
    'M17.6 9.6 L17.8 9 L18 8.3 L18.2 7.6 L18.5 7 L18.7 6.3 L19 5.7 L19.2 5.1 L19.5 4.5 L19.7 3.9 L20 3.3 L20.2 2.7 L20.4 2.1 L20.6 1.6 L20.8 1 L20.8 1 L20.3 1.4 L19.9 1.8 L19.5 2.3 L19.1 2.8 L18.7 3.3 L18.3 3.8 L17.9 4.4 L17.5 5 L17.2 5.6 L16.8 6.3 L16.5 7 L16.3 7.7 L16 8.4 L15.8 9.2 Z',
    'M17.4 11.2 L18.3 11 L19.2 10.8 L20.2 10.6 L21.2 10.3 L22.2 10 L23.1 9.6 L24.1 9.2 L25.1 8.8 L26.1 8.3 L27 7.7 L27.9 7 L28.8 6.3 L29.6 5.5 L30.4 4.6 L30.4 4.6 L29.4 5.2 L28.5 5.8 L27.5 6.3 L26.5 6.8 L25.6 7.2 L24.6 7.5 L23.6 7.8 L22.7 8.1 L21.7 8.4 L20.7 8.6 L19.8 8.8 L18.8 9 L17.9 9.2 L17 9.4 Z',
    'M17.4 12.6 L18.5 12.7 L19.7 12.8 L20.8 12.9 L21.8 13.1 L22.9 13.4 L23.8 13.8 L24.8 14.2 L25.6 14.8 L26.5 15.4 L27.2 16.2 L27.9 17.2 L28.6 18.3 L29.1 19.5 L29.6 21 L29.6 21 L29.4 19.5 L29.1 18.1 L28.6 16.8 L28 15.6 L27.3 14.6 L26.5 13.7 L25.5 13 L24.5 12.4 L23.4 11.8 L22.3 11.4 L21.1 11.1 L19.9 10.9 L18.7 10.8 L17.4 10.8 Z',
    'M16.2 13.4 L16.8 14.2 L17.4 15 L18 15.8 L18.7 16.6 L19.3 17.6 L20 18.6 L20.6 19.6 L21.2 20.8 L21.9 22.1 L22.5 23.5 L23.1 25 L23.7 26.7 L24.2 28.6 L24.8 30.6 L24.8 30.6 L24.6 28.5 L24.2 26.6 L23.9 24.8 L23.4 23.2 L23 21.7 L22.5 20.3 L21.9 19 L21.4 17.8 L20.8 16.7 L20.2 15.7 L19.5 14.7 L18.9 13.8 L18.3 13 L17.6 12.2 Z',
    'M15.7 7.9 L15.6 7.7 L15.6 7.5 L15.5 7.4 L15.5 7.3 L15.4 7.1 L15.4 7 L15.3 6.9 L15.3 6.7 L15.2 6.6 L15.2 6.5 L15.2 6.3 L15.1 6.2 L15.1 6.1 L15 5.9 L15 5.9 L14.9 6 L14.8 6.2 L14.8 6.3 L14.7 6.5 L14.7 6.6 L14.7 6.8 L14.7 7 L14.7 7.1 L14.7 7.3 L14.7 7.5 L14.7 7.6 L14.8 7.8 L14.8 8 L14.9 8.1 Z',
    'M17.1 8.1 L17.2 8 L17.2 7.8 L17.3 7.6 L17.3 7.5 L17.3 7.3 L17.3 7.1 L17.3 7 L17.3 6.8 L17.3 6.6 L17.3 6.5 L17.2 6.3 L17.2 6.2 L17.1 6 L17 5.9 L17 5.9 L16.9 6.1 L16.9 6.2 L16.8 6.3 L16.8 6.5 L16.8 6.6 L16.7 6.7 L16.7 6.9 L16.6 7 L16.6 7.1 L16.5 7.3 L16.5 7.4 L16.4 7.5 L16.4 7.7 L16.3 7.9 Z',
  ],
  head: { cx: 16, cy: 9.1, r: 1.75 },
  thorax: { cx: 16, cy: 10.8, rx: 1.55, ry: 1.5 },
  abdomen:
    'M16 10.7 C18.5 12.1 19.5 14.8 19.0 18.1 C18.6 21.3 17.6 24.1 16 26.8 ' +
    'C14.4 24.1 13.4 21.3 13.0 18.1 C12.5 14.8 13.5 12.1 16 10.7 Z',
};

/** The mark's shapes only — wrap in an <svg>/<g> that sets the fill. */
export function SpiderMarkPaths() {
  const m = SPIDER_MARK;
  return (
    <>
      {m.legs.map((d, i) => (
        <path key={i} d={d} />
      ))}
      <circle cx={m.head.cx} cy={m.head.cy} r={m.head.r} />
      <ellipse cx={m.thorax.cx} cy={m.thorax.cy} rx={m.thorax.rx} ry={m.thorax.ry} />
      <path d={m.abdomen} />
    </>
  );
}
