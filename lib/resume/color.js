// Colour helpers for the résumé sheet.
//
// The v5 schema stores colours as `rgba(r, g, b, a)` STRINGS, not hex. Upstream
// Reactive Resume v4 templates tint panels with a `hexToRgb(hex, alpha)` helper
// that assumes `#rrggbb` and returns garbage for an rgba input — so every ported
// template that needs a translucent fill has to go through `rgba()` here
// instead. (That's gengar, glalie, leafish and azurill in pass 2.)

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB_FN = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i;

/** Parse hex or rgb()/rgba() into {r,g,b,a}. Returns null for anything else. */
export function parseColor(input) {
  const s = String(input ?? '').trim();
  const hex = HEX.exec(s);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  const fn = RGB_FN.exec(s);
  if (fn) {
    const rawA = fn[4];
    const a = rawA === undefined ? 1 : (rawA.endsWith('%') ? parseFloat(rawA) / 100 : parseFloat(rawA));
    return {
      r: Math.round(Number(fn[1])), g: Math.round(Number(fn[2])), b: Math.round(Number(fn[3])),
      a: Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1,
    };
  }
  return null;
}

/**
 * Normalise any accepted colour to `rgba(r, g, b, a)`, optionally overriding
 * alpha. Unparseable input falls back rather than emitting an invalid CSS value
 * — an invalid colour makes the whole declaration drop, which reads as "the
 * theme didn't apply" and is a miserable thing to debug.
 */
export function rgba(input, alpha, fallback = 'rgba(0, 0, 0, 1)') {
  const c = parseColor(input);
  if (!c) return alpha === undefined ? fallback : rgba(fallback, alpha);
  const a = alpha === undefined ? c.a : Math.min(1, Math.max(0, Number(alpha)));
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
}

/** Perceived luminance (0–1), for picking readable ink over a filled panel. */
export function luminance(input) {
  const c = parseColor(input);
  if (!c) return 0;
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** Black or white, whichever stays legible on `input`. */
export const readableOn = (input) => (luminance(input) > 0.45 ? 'rgba(0, 0, 0, 1)' : 'rgba(255, 255, 255, 1)');
