// Generates the app icon (spidey-red ◈ on a dark navy rounded square) with no
// external tooling — draws pixels, encodes a PNG, and wraps it in an ICO.
// Produces electron/icon.png (window/taskbar) and electron/icon.ico (shortcut).
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const S = 256;
const buf = Buffer.alloc(S * S * 4);
const set = (x, y, r, g, b, a) => {
  const i = (y * S + x) * 4;
  buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
};
const lerp = (a, b, t) => Math.round(a + (b - a) * t);

const cx = 128, cy = 128;
const top = [255, 90, 102];   // #FF5A66 — light spidey red
const bot = [225, 31, 47];    // #E11F2F — deep red
const dOut = 86, dIn = 30;
const pad = 6, r = 54;

function insideRounded(x, y) {
  const minx = pad, maxx = S - pad, miny = pad, maxy = S - pad;
  if (x < minx || x >= maxx || y < miny || y >= maxy) return false;
  const nx = x < minx + r ? minx + r : x > maxx - r - 1 ? maxx - r - 1 : x;
  const ny = y < miny + r ? miny + r : y > maxy - r - 1 ? maxy - r - 1 : y;
  const dx = x - nx, dy = y - ny;
  return dx * dx + dy * dy <= r * r;
}

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    if (!insideRounded(x, y)) { set(x, y, 0, 0, 0, 0); continue; }
    const vt = y / S;
    let R = lerp(16, 8, vt), G = lerp(19, 10, vt), B = lerp(42, 22, vt); // navy dark bg
    const md = Math.abs(x - cx) + Math.abs(y - cy);
    if (md <= dOut && md >= dIn) {
      const t = (y - (cy - dOut)) / (2 * dOut);
      R = lerp(top[0], bot[0], t); G = lerp(top[1], bot[1], t); B = lerp(top[2], bot[2], t);
    } else if (md > dOut && md < dOut + 9) {
      const a = ((dOut + 9 - md) / 9) * 0.55; // red glow around the diamond
      R = lerp(R, 255, a); G = lerp(G, 70, a); B = lerp(B, 85, a);
    }
    set(x, y, R, G, B, 255);
  }
}

// --- PNG encoding ----------------------------------------------------
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const rawLen = S * (1 + S * 4);
const raw = Buffer.alloc(rawLen);
for (let y = 0; y < S; y++) {
  raw[y * (1 + S * 4)] = 0; // filter: none
  buf.copy(raw, y * (1 + S * 4) + 1, y * S * 4, y * S * 4 + S * 4);
}
const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
writeFileSync(path.join(dir, 'icon.png'), png);

// --- ICO wrapping the PNG (Vista+ supports PNG-compressed entries) ----
const icoDir = Buffer.alloc(6);
icoDir.writeUInt16LE(0, 0); icoDir.writeUInt16LE(1, 2); icoDir.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0; entry[1] = 0; // 0 => 256px
entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(png.length, 8); entry.writeUInt32LE(22, 12);
writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([icoDir, entry, png]));

console.log('› Wrote electron/icon.png and electron/icon.ico');
