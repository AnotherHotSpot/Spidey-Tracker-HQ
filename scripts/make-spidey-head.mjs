// One-time prep: crop the head out of the full-body Spider-Man (Brand New Day)
// GLB and write a tiny position-only model for the Jarvis hologram.
//
//   node scripts/make-spidey-head.mjs <source.glb>
//
// The source (Sketchfab, ~368 MB — almost all of it textures) is a rigged
// T-pose full body. The hologram only needs the head as raw geometry: the
// renderer strips every attribute but POSITION and shades it with its own
// Fresnel shader, so materials/textures/skin/normals/UVs are dead weight.
// We bake each node's world matrix, keep only triangles fully inside the
// head band (found by inspection: the figure spans y 0..9.66, chin ≈ 8.85,
// neck ≈ 8.5), and emit one merged indexed primitive. The eye lenses and
// mask plate are separate shells — the renderer is told to keep ALL shells
// for this model (unlike Alfred, whose satellite eyeballs were junk).
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const SRC = process.argv[2];
if (!SRC) {
  console.error('Usage: node scripts/make-spidey-head.mjs <source.glb>');
  process.exit(1);
}
const OUT = new URL('../frontend/public/models/spiderman.glb', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/, '$1');

// Head band in world units (bind pose). Y_CUT sits below the shoulder line so
// the crop reads as a proper bust: full head, the whole neck, and the tops of
// the shoulders/traps (user request, v0.74.1 — was 8.5, a bare neck stub).
// X_MAX keeps the deltoid caps but cuts the T-pose arms.
const Y_CUT = 8.1;
const X_MAX = 1.4;

const xf = (m, x, y, z) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const src = await io.read(SRC);

const outPos = [];
const outIdx = [];
let base = 0;

for (const node of src.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const m = node.getWorldMatrix();
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    if (!pos) continue;
    const arr = pos.getArray();
    const n = pos.getCount();
    const world = new Float32Array(n * 3);
    const keepV = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = xf(m, arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]);
      world[i * 3] = x; world[i * 3 + 1] = y; world[i * 3 + 2] = z;
      keepV[i] = y >= Y_CUT && Math.abs(x) <= X_MAX ? 1 : 0;
    }
    const idx = prim.getIndices()
      ? prim.getIndices().getArray()
      : Uint32Array.from({ length: n }, (_, i) => i);
    // remap: only vertices referenced by fully-kept triangles survive
    const remap = new Int32Array(n).fill(-1);
    let kept = 0;
    const tri = [];
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      if (!(keepV[a] && keepV[b] && keepV[c])) continue;
      for (const v of [a, b, c]) {
        if (remap[v] === -1) {
          remap[v] = kept++;
          outPos.push(world[v * 3], world[v * 3 + 1], world[v * 3 + 2]);
        }
        tri.push(base + remap[v]);
      }
    }
    if (tri.length) outIdx.push(...tri);
    base += kept;
  }
}

if (!outIdx.length) throw new Error('crop produced no triangles — check Y_CUT');
console.log(`kept ${base} verts, ${outIdx.length / 3} tris`);

const doc = new Document();
const buffer = doc.createBuffer();
const position = doc.createAccessor()
  .setType('VEC3')
  .setArray(new Float32Array(outPos))
  .setBuffer(buffer);
const indices = doc.createAccessor()
  .setType('SCALAR')
  .setArray(base > 65535 ? new Uint32Array(outIdx) : new Uint16Array(outIdx))
  .setBuffer(buffer);
const prim = doc.createPrimitive().setAttribute('POSITION', position).setIndices(indices);
const outMesh = doc.createMesh('spidey-head').addPrimitive(prim);
const outNode = doc.createNode('spidey-head').setMesh(outMesh);
doc.createScene().addChild(outNode);

await new NodeIO().write(OUT, doc);
console.log(`wrote ${OUT}`);
