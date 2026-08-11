// Generator for components/spiderMark.jsx — the HQ spider mark.
//
// ORIGINAL art in the style of the classic movie chest emblem: each leg is a
// hand-placed cubic-bezier centerline, offset into a closed tapered outline
// (wide root → pointed tip) — the taper is what gives the emblem its look;
// plain SVG strokes can't do it. Tweak the centerlines below, run
// `node scripts/make-spider-mark.mjs`, paste the printed `legs` array into
// components/spiderMark.jsx, and eyeball spider-mark.png / -sizes.png that
// land next to this script.
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const bez = (p, t) => {
  const u = 1 - t;
  return [
    u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0],
    u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1],
  ];
};
const dbez = (p, t) => {
  const u = 1 - t;
  return [
    3 * u * u * (p[1][0] - p[0][0]) + 6 * u * t * (p[2][0] - p[1][0]) + 3 * t * t * (p[3][0] - p[2][0]),
    3 * u * u * (p[1][1] - p[0][1]) + 6 * u * t * (p[2][1] - p[1][1]) + 3 * t * t * (p[3][1] - p[2][1]),
  ];
};

// TAPER_POW > 1 holds the leg near its root width for most of its length and
// then spikes to a point — the emblem's legs are bold, not wispy. A linear
// taper (pow 1) reads as a thin insect leg and was visibly wrong.
const TAPER_POW = 2.1;

function taperedLeg(ctrl, w0, w1, steps = 14) {
  const left = [], right = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [x, y] = bez(ctrl, t);
    let [dx, dy] = dbez(ctrl, t);
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const w = (w0 + (w1 - w0) * Math.pow(t, TAPER_POW)) / 2;
    left.push([x + nx * w, y + ny * w]);
    right.push([x - nx * w, y - ny * w]);
  }
  const pts = left.concat(right.reverse());
  const f = (n) => String(Math.round(n * 10) / 10);
  return 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join(' L') + ' Z';
}

const mirror = (ctrl) => ctrl.map(([x, y]) => [32 - x, y]);

// Left-side centerlines; the right side is a mirror. Roots stay in a tight
// cluster at the thorax (x 14.4–15.4, y 9–13) — that cluster is what makes it
// read as the emblem rather than a generic bug.
const LEGS_L = [
  // front — steep rise to the top edge, tip splayed slightly outward
  { c: [[15.3, 9.4], [14.4, 6.0], [12.6, 3.2], [11.2, 1.0]], w0: 1.9, w1: 0.08 },
  // upper-out — the wide "antler" reach into the top corner
  { c: [[14.8, 10.3], [10.6, 9.4], [5.6, 8.4], [1.6, 4.6]], w0: 1.9, w1: 0.08 },
  // mid-out — straight out, then a hard elbow turning down the flank
  { c: [[14.6, 11.7], [9.0, 11.8], [3.6, 13.6], [2.4, 21.0]], w0: 1.9, w1: 0.08 },
  // hind — long bowed sweep down past the abdomen to the bottom edge
  { c: [[15.1, 12.8], [12.2, 16.4], [9.0, 20.6], [7.2, 30.6]], w0: 1.9, w1: 0.08 },
];
const FANGS_L = [{ c: [[15.3, 8.0], [15.0, 7.2], [14.9, 6.6], [15.0, 5.9]], w0: 0.85, w1: 0.1 }];

const LEG_PATHS = [
  ...LEGS_L.map((l) => taperedLeg(l.c, l.w0, l.w1)),
  ...LEGS_L.map((l) => taperedLeg(mirror(l.c), l.w0, l.w1)),
  ...FANGS_L.map((l) => taperedLeg(l.c, l.w0, l.w1)),
  ...FANGS_L.map((l) => taperedLeg(mirror(l.c), l.w0, l.w1)),
];

const HEAD = { cx: 16, cy: 9.1, r: 1.75 };
const THORAX = { cx: 16, cy: 10.8, rx: 1.55, ry: 1.5 };
const ABDOMEN =
  'M16 10.7 C18.5 12.1 19.5 14.8 19.0 18.1 C18.6 21.3 17.6 24.1 16 26.8 ' +
  'C14.4 24.1 13.4 21.3 13.0 18.1 C12.5 14.8 13.5 12.1 16 10.7 Z';

const svg = (color, bg) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" fill="${bg}"/>
  <g fill="${color}">
    ${LEG_PATHS.map((d) => `<path d="${d}"/>`).join('\n    ')}
    <circle cx="${HEAD.cx}" cy="${HEAD.cy}" r="${HEAD.r}"/>
    <ellipse cx="${THORAX.cx}" cy="${THORAX.cy}" rx="${THORAX.rx}" ry="${THORAX.ry}"/>
    <path d="${ABDOMEN}"/>
  </g>
</svg>`;

console.log(JSON.stringify({ legs: LEG_PATHS, head: HEAD, thorax: THORAX, abdomen: ABDOMEN }, null, 1));

await sharp(Buffer.from(svg('#1e1e14', '#ffffff'))).resize(512, 512).png()
  .toFile(path.join(HERE, 'spider-mark.png'));
const cells = await Promise.all(
  [16, 24, 32].map((s) =>
    sharp(Buffer.from(svg('#1e1e14', '#ffffff'))).resize(s, s).png().toBuffer()
      .then((b) => sharp(b).resize(s * 8, s * 8, { kernel: 'nearest' }).png().toBuffer()),
  ),
);
await sharp({ create: { width: 32 * 8 * 3 + 40, height: 32 * 8 + 20, channels: 3, background: '#dddddd' } })
  .composite(cells.map((input, i) => ({ input, left: 10 + i * (32 * 8 + 10), top: 10 })))
  .png()
  .toFile(path.join(HERE, 'spider-mark-sizes.png'));
