// The holographic Jarvis face — a self-contained Three.js renderer.
// Loads the Alfred head (GLB or OBJ) if present, else a sculpted stand-in, and
// draws it as a glowing cyan/teal hologram: Fresnel rim + a key-light diffuse
// term (so the sculpt reads from the front, not just the silhouette), moving
// scanlines, a ghosted x-ray interior, and a procedural "jaw" that opens with
// the voice — no rig required, the mouth motion is a vertex-shader
// displacement of the lower-face band driven by an audio-amplitude uniform.
// The stand-in also gets overlay features: two glowing eyes (which blink) and
// a mouth slit that opens with the audio level.
//
// Drivers set from React each frame: setState(idle|listening|thinking|speaking)
// and setLevel(0..1). Everything else (idle sway, blink, breathing, look-at,
// glitch on state change) is internal.
import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeVertices, mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// Ember only — deep, dark, saturated HQ red (--accent #ff6a3a / --accent-2
// #e2401f). The BIG page and the MINI corner head have separate looks: the
// user liked the mini as it was (v0.21.2 constants, restored verbatim below)
// and wants the full page darker and punchier. `fog` holds the two
// haze-layer tints; BG is a warm maroon-black (blue-black gave a grey cast).
const THEMES = {
  ember: {
    a: [0.32, 0.025, 0.01], b: [1.00, 0.16, 0.05], bloom: 0.5,
    fog: [[0.9, 0.12, 0.04], [0.7, 0.08, 0.03]],
    mini: { a: [0.40, 0.045, 0.02], b: [1.00, 0.20, 0.08] },
  },
};
// Per-mode glow constants (fres = rim, diff = key light, amb = floor).
// big diff/amb raised in v0.49 — the v0.22 deep-dark tune left the facial
// features unreadable head-on; the GRADE pass caps clipping now, so the face
// can afford a real key light without washing to white.
const LOOK = {
  big:  { fres: 1.3, diff: 0.60, amb: 0.055, gain: 1.0 },
  mini: { fres: 1.0, diff: 0.62, amb: 0.07, gain: 1.4 },  // v0.21.2, restored
};
const BG = 0x060203; // near-black maroon night sky — darker than v0.47 so the stars read

// Final full-screen grade (big mode only). Two jobs:
// 1) Kill the white tint: additive blending + bloom let R, G and B all clip
//    to 1.0 where the rim, rain and haze stack up, which reads as a washed
//    white core on the orange. Clamping G and B to a fixed fraction of R
//    forces every pixel back inside the ember gamut — the hottest a pixel can
//    ever get is a rich amber, never white.
// 2) A gentle vignette so the corners fall off into the dark.
const GRADE = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      c.g = min(c.g, c.r * 0.60);
      c.b = min(c.b, c.r * 0.34);
      // the bloom chain runs in half-float, so channels arrive ABOVE 1.0 —
      // without this normalize the hardware clamp flattens hot pixels to
      // white (r is the max channel after the gamut clamp above)
      c.rgb /= max(1.0, c.r);
      c.rgb *= 1.0 - smoothstep(0.5, 1.0, distance(vUv, vec2(0.5)) * 1.15) * 0.42;
      gl_FragColor = c;
    }
  `,
};

// The camera sees ~2.36 world units of height at the head's depth; keep the
// head comfortably inside the frame (v0.18 scaled it to 2.5 — bigger than the
// viewport, which is why it read as a wall-to-wall egg).
const HEAD_HEIGHT = 1.7;

// No face animations by user request: the voice-driven jaw/mouth vertex
// displacement is gone — the head is a still sculpt (stare/breathe/glitch
// only, none of which deform the face).
const VERT = /* glsl */`
  uniform float uTime, uGlitch;
  varying vec3 vNormal, vView, vPos;
  float hash(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7)))*43758.5453); }
  void main(){
    vec3 pos = position;
    vec3 nor = normalize(normal);
    float n = hash(floor(position * 42.0) + floor(uTime * 9.0));
    pos += nor * (n - 0.5) * uGlitch * 0.05;                     // hologram instability
    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * nor);
    vView = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG = /* glsl */`
  uniform float uTime, uPulse, uGain, uFres, uDiff, uAmb;
  uniform vec3 uColorA, uColorB;
  varying vec3 vNormal, vView, vPos;
  void main(){
    vec3 N = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    vec3 V = normalize(vView);
    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.3);
    // Key light from the upper front-left: this is what makes the brow, nose,
    // lips, and sockets visible head-on instead of a flat rim-lit egg.
    float diff = clamp(dot(N, normalize(vec3(0.35, 0.5, 0.8))), 0.0, 1.0);
    diff *= diff;
    float scan = mix(0.82, 1.0, 0.5 + 0.5 * sin(vPos.y * 58.0 - uTime * 3.0));
    float sweep = smoothstep(0.05, 0.0, abs(fract(vPos.y * 0.14 - uTime * 0.09) - 0.5));
    // per-mode look: dim ambient/diffuse keeps shadows black, hot rim makes
    // the color pop at the silhouette (values come from LOOK[mode])
    float glow = (fres * uFres + diff * uDiff + uAmb) * scan;
    glow += sweep * 0.3;
    glow *= (0.85 + 0.15 * uPulse);                   // breathing / thinking pulse
    if (!gl_FrontFacing) glow *= 0.22;                 // ghost the interior, keep the front crisp
    glow *= uGain;                                      // mini mode compensates for no bloom
    vec3 col = mix(uColorA, uColorB, clamp(fres * 0.9 + diff * 0.4, 0.0, 1.0));
    gl_FragColor = vec4(col * glow, clamp(glow, 0.0, 1.0));
  }
`;

// --- procedural night-city painters (2048×256 skyline canvases) ---------------
// Roku-City-style easter eggs at fixed canvas x positions. The plane is 26
// world units wide but a 16:9 viewport only shows canvas x ≈ 660–1390
// (ultrawide ≈ 540–1500), so every landmark lives inside that band.
// worldX ≈ (x/2048 − 0.5)·26.
const WIN_COLORS = ['#ff8a3c', '#ffab5e', '#e2401f'];
const PANEL = '#140708';

function drawWindows(g, x, top, w, bottom = 248) {
  for (let wy = top; wy < bottom; wy += 9) {
    for (let wx = x + 5; wx < x + w - 6; wx += 8) {
      if (Math.random() < 0.16) {
        g.globalAlpha = 0.45 + Math.random() * 0.55;
        g.fillStyle = WIN_COLORS[(Math.random() * 3) | 0];
        g.fillRect(wx, wy, 3, 4);
      }
    }
  }
  g.globalAlpha = 1;
}

// Empire State: stepped art-deco tiers + spire with a red beacon.
function drawEmpireState(g, body, x) {
  const tiers = [[0, 96, 80], [12, 72, 136], [24, 48, 178], [34, 28, 198]];
  g.fillStyle = body;
  for (const [dx, w, h] of tiers) g.fillRect(x + dx, 256 - h, w, h);
  g.fillRect(x + 46, 256 - 220, 4, 24);
  g.fillStyle = '#ff5a2a';
  g.fillRect(x + 45, 256 - 223, 6, 3);
  let prevTop = 250;
  for (const [dx, w, h] of tiers) {
    const top = 256 - h;
    drawWindows(g, x + dx, top + 6, w, prevTop - 4);
    prevTop = top;
  }
}

// Stark/Avengers Tower (v0.50, drawn from reference): cantilevered landing
// pad top-left with edge lights, a long concave sweep down the left face,
// stepped crown + antenna, grounded on a two-tier podium, glowing "A".
function drawStarkTower(g, body, x) {
  const top = 256 - 178;
  g.fillStyle = body;
  g.fillRect(x - 6, 256 - 34, 86, 34);          // podium tiers
  g.fillRect(x, 256 - 52, 74, 22);
  g.beginPath();
  g.moveTo(x + 14, 256 - 52);
  g.quadraticCurveTo(x + 26, top + 118, x - 14, top + 34); // concave sweep to the pad tip
  g.lineTo(x - 14, top + 25);                   // landing-pad lip
  g.lineTo(x + 24, top + 25);                   // pad surface
  g.lineTo(x + 30, top + 8);                    // crown
  g.lineTo(x + 56, top + 8);
  g.lineTo(x + 62, top + 20);
  g.lineTo(x + 68, top + 20);
  g.lineTo(x + 68, 256 - 52);
  g.closePath();
  g.fill();
  g.fillRect(x + 40, top - 12, 3, 20);          // antenna
  g.fillStyle = '#ffab5e';
  for (let i = 0; i < 5; i++) g.fillRect(x - 12 + i * 7, top + 23, 3, 2); // pad edge lights
  const ax = x + 48, ay = top + 52;
  g.strokeStyle = '#ffab5e'; g.lineWidth = 3.2; g.globalAlpha = 0.95;
  g.beginPath();
  g.moveTo(ax - 7, ay + 10); g.lineTo(ax, ay - 7); g.lineTo(ax + 7, ay + 10);
  g.moveTo(ax - 4, ay + 4); g.lineTo(ax + 4.5, ay + 4);
  g.stroke();
  g.beginPath();
  g.moveTo(ax - 7, ay + 10); g.lineTo(ax - 11, ay + 6);   // the Avengers mark's swoosh
  g.stroke();
  g.globalAlpha = 1;
  drawWindows(g, x + 26, top + 96, 42, 244);
}

// Chess rook: square tower with a collar and crenellated battlements.
function drawRookTower(g, body, x) {
  const w = 56, h = 118, top = 256 - h;
  g.fillStyle = body;
  g.fillRect(x + 4, top + 14, w - 8, h - 14);
  g.fillRect(x, top + 8, w, 10);
  const mw = (w - 4) / 4;
  for (let i = 0; i < 4; i++) g.fillRect(x + 2 + i * mw + 2, top, mw - 4, 12);
  drawWindows(g, x + 4, top + 24, w - 8);
}

// A rooftop billboard on a host building; `art` paints the amber artwork.
function drawBillboard(g, body, x, art) {
  const bw = 90, bh = 80, btop = 256 - bh;
  g.fillStyle = body;
  g.fillRect(x, btop, bw, bh);
  drawWindows(g, x, btop + 6, bw);
  const pw = 78, ph = 30, px = x + (bw - pw) / 2, py = btop - ph - 8;
  g.fillStyle = body;
  g.fillRect(px + 10, py + ph, 3, 8);
  g.fillRect(px + pw - 13, py + ph, 3, 8);
  g.fillStyle = PANEL;
  g.fillRect(px, py, pw, ph);
  g.strokeStyle = '#3a1710'; g.lineWidth = 1.5;
  g.strokeRect(px, py, pw, ph);
  art(g, px, py, pw, ph);
}

// 911 side profile (v0.50, eyeball-verified at 6x): upright round headlight,
// hood dip, windshield to roof apex, the long flyline arc to a ducktail,
// greenhouse cutout, wheel arches with wheels.
function artPorsche(g, px, py, pw, ph) {
  g.save();
  g.translate(px + (pw - 64) / 2, py + (ph - 20) / 2);
  g.fillStyle = '#ff8a3c'; g.globalAlpha = 0.95;
  g.beginPath();
  g.moveTo(1, 14);
  g.quadraticCurveTo(1, 10.4, 3.5, 9.6);
  g.quadraticCurveTo(6.5, 7.6, 9.5, 8.2);
  g.quadraticCurveTo(13, 9.2, 18, 9.3);
  g.lineTo(22, 9.2);
  g.quadraticCurveTo(28, 4.0, 34, 3.5);
  g.quadraticCurveTo(41, 3.4, 47, 6.4);
  g.quadraticCurveTo(53, 8.4, 56.5, 9.0);
  g.lineTo(58, 8.4);
  g.lineTo(59.5, 8.8);
  g.quadraticCurveTo(61.5, 9.8, 62, 11);
  g.quadraticCurveTo(62.8, 12, 62.8, 14);
  g.closePath();
  g.fill();
  g.fillStyle = PANEL;
  g.beginPath();
  g.moveTo(24.5, 8.9);
  g.quadraticCurveTo(29, 4.8, 34, 4.5);
  g.quadraticCurveTo(39.5, 4.4, 44.5, 7.0);
  g.lineTo(41.5, 8.7);
  g.closePath();
  g.fill();
  g.beginPath(); g.arc(13.5, 14, 5.2, Math.PI, 0); g.fill();
  g.beginPath(); g.arc(50, 14, 5.2, Math.PI, 0); g.fill();
  g.fillStyle = '#ff8a3c';
  g.beginPath(); g.arc(13.5, 14, 3, Math.PI, 0); g.fill();
  g.beginPath(); g.arc(50, 14, 3, Math.PI, 0); g.fill();
  g.globalAlpha = 1;
  g.restore();
}

// Sitting dog profile (v0.50, eyeball-verified at 6x): distinct jutting
// muzzle, two pointed ears, chest over straight front legs, sloped back to a
// round haunch, tail swept up, notch between fore and hind legs.
function artDog(g, px, py, pw, ph) {
  g.save();
  g.translate(px + pw / 2 - 16, py + ph - 3);
  g.fillStyle = '#ffab5e'; g.globalAlpha = 0.95;
  g.beginPath();
  g.moveTo(2, 0);
  g.lineTo(5.5, 0);
  g.lineTo(6, -10);
  g.quadraticCurveTo(6, -15, 8.5, -17);
  g.lineTo(6.5, -19.5);
  g.lineTo(-0.5, -20.5);
  g.lineTo(-1, -22.8);
  g.lineTo(6, -23.6);
  g.lineTo(7.5, -28.5); g.lineTo(10.5, -24);
  g.lineTo(12.5, -28.5); g.lineTo(14.5, -23);
  g.quadraticCurveTo(16, -20.5, 15.5, -17.5);
  g.quadraticCurveTo(21, -14.5, 25, -11.5);
  g.quadraticCurveTo(30, -9, 30, -3.5);
  g.quadraticCurveTo(34, -6, 35, -2);
  g.quadraticCurveTo(35.3, -0.3, 33, 0);
  g.lineTo(21, 0);
  g.lineTo(21, -2.2); g.lineTo(10.5, -2.2); g.lineTo(10.5, 0);
  g.closePath();
  g.fill();
  g.globalAlpha = 1;
  g.restore();
}

// Statue of Liberty in silhouette on the far layer — lit torch. Scaled about
// her ground point so `s` can lift her over the near layer's rooftops.
function drawLiberty(g, body, x, s = 1) {
  g.save();
  g.translate(x, 256);
  g.scale(s, s);
  g.translate(0, -256);
  g.fillStyle = body;
  g.fillRect(0, 236, 44, 20);
  g.fillRect(8, 214, 28, 24);
  g.beginPath();
  g.moveTo(12, 214); g.lineTo(15, 176); g.lineTo(29, 176); g.lineTo(32, 214);
  g.closePath();
  g.fill();
  g.fillRect(19, 166, 6, 10);
  g.strokeStyle = body; g.lineWidth = 1.5;
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i - 2) * 0.35;
    g.beginPath();
    g.moveTo(22, 168);
    g.lineTo(22 + Math.cos(a) * 7, 168 + Math.sin(a) * 7);
    g.stroke();
  }
  g.beginPath();
  g.moveTo(28, 180); g.lineTo(34, 157); g.lineTo(37, 158); g.lineTo(31, 181);
  g.closePath();
  g.fill();
  g.fillStyle = '#ffab5e';
  g.fillRect(33, 151, 5, 6);
  g.restore();
}

// Elevated rail across the whole near layer — the train rides this deck.
const RAIL_DECK_Y = 138; // canvas y; keep in sync with the train's world y
function drawRail(g, body) {
  g.fillStyle = body;
  g.fillRect(0, RAIL_DECK_Y, 2048, 4);
  for (let x = 20; x < 2048; x += 66) g.fillRect(x, RAIL_DECK_Y + 4, 3, 256 - RAIL_DECK_Y - 4);
}

// Classic bat silhouette in unit coords (fill after g.scale) — wide wings,
// curled tips, deep scallops, center tail point. Eyeball-verified at 78px.
function batSilhouette(g) {
  g.beginPath();
  g.moveTo(0, -0.16);
  g.lineTo(0.045, -0.16);
  g.lineTo(0.075, -0.34); g.lineTo(0.125, -0.16);
  g.quadraticCurveTo(0.55, -0.22, 0.98, -0.21);
  g.quadraticCurveTo(0.86, -0.05, 0.82, 0.11);
  g.quadraticCurveTo(0.55, 0.02, 0.45, 0.16);
  g.quadraticCurveTo(0.22, 0.05, 0.10, 0.20);
  g.quadraticCurveTo(0.05, 0.12, 0, 0.30);
  g.quadraticCurveTo(-0.05, 0.12, -0.10, 0.20);
  g.quadraticCurveTo(-0.22, 0.05, -0.45, 0.16);
  g.quadraticCurveTo(-0.55, 0.02, -0.82, 0.11);
  g.quadraticCurveTo(-0.86, -0.05, -0.98, -0.21);
  g.quadraticCurveTo(-0.55, -0.22, -0.125, -0.16);
  g.lineTo(-0.075, -0.34); g.lineTo(-0.045, -0.16);
  g.closePath();
}

// --- a sculpted stand-in head (until the Alfred model is dropped in) -----------
// Returns { geometry, anchors } — anchors.mouth is the mouth position in the
// geometry's own coordinate space, so _setMesh can place the mouth slit after
// it centers and scales the head. (No eye overlays — removed by request.)
function buildStandInHead() {
  const g = new THREE.SphereGeometry(1, 128, 128);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  const bump = (d, s) => Math.exp(-(d * d) / (2 * s * s));
  const ss = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  // One deformation function used for every vertex; feature coordinates are in
  // the ORIGINAL unit-sphere space (x, y, z0), displacement lands on v.z.
  const sculpt = (x, y, z0) => {
    const out = new THREE.Vector3(x * 0.72, y * 0.98, z0 * 0.86);
    if (out.z < 0) out.z *= 0.74;                       // flatter back of skull
    if (y < -0.15) out.x *= 1 - (-0.15 - y) * 0.26;     // jaw taper
    const ax = Math.abs(x);
    const front = ss(0.1, 0.5, z0);                     // features fade to the sides
    let dz = 0;
    dz += bump(y - 0.28, 0.10) * ss(0.75, 0.35, ax) * 0.08;                 // brow ridge
    dz -= bump(Math.hypot(ax - 0.31, (y - 0.13) * 1.15), 0.17) * 0.16;      // eye sockets
    dz += bump(ax, 0.085) * ss(0.30, -0.10, y) * ss(-0.42, -0.18, y) * 0.16; // nose bridge
    dz += bump(Math.hypot(ax, y + 0.22), 0.10) * 0.14;                      // nose tip
    dz += bump(Math.hypot(ax - 0.10, y + 0.27), 0.05) * 0.05;               // nostrils
    dz -= bump(Math.hypot(ax, y + 0.34), 0.05) * 0.03;                      // philtrum
    dz += bump((y + 0.42) * 1.6, 0.06) * ss(0.40, 0.10, ax) * 0.06;         // upper lip
    dz -= bump((y + 0.47) * 1.8, 0.045) * ss(0.34, 0.08, ax) * 0.045;       // mouth crease
    dz += bump(Math.hypot(ax, y + 0.55), 0.09) * 0.05;                      // lower lip
    dz += bump(Math.hypot(ax, y + 0.75), 0.14) * 0.08;                      // chin
    dz += bump(Math.hypot(ax - 0.38, y + 0.10), 0.16) * 0.05;               // cheekbones
    out.z += front * dz;
    return out;
  };
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const s = sculpt(v.x, v.y, v.z);
    p.setXYZ(i, s.x, s.y, s.z);
  }
  g.computeVertexNormals();
  const surface = (x, y) => sculpt(x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y)));
  const mouth = surface(0, -0.42);
  mouth.z += 0.03;                                      // slit floats just off the lips
  return { geometry: g, anchors: { mouth } };
}

// Processed-geometry cache: parsing + welding the 20MB GLB costs seconds, so
// the result is kept per modelDir. The mini orb head and every /jarvis visit
// after the first get the head instantly. (_setMesh clones, cache stays pure.)
const geoCache = new Map();

export class HoloFace {
  constructor(canvas, { theme = 'ember', modelDir = '/models', mini = false } = {}) {
    this.canvas = canvas;
    this.theme = THEMES[theme] || THEMES.ember;
    this.mini = mini;      // small always-on orb head: no rain, no fog, tight framing
    this.state = 'idle';
    this.level = 0;        // target audio level
    this._level = 0;       // smoothed
    this._pulse = 0;
    this._glitch = 0;
    this._stateGlitch = 0;
    this.pointer = { x: 0, y: 0 };
    this.rain = [];
    this.fogLayers = [];
    this.disposed = false;
    this._init(modelDir);
  }

  _init(modelDir) {
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 600;
    // Full-screen mode: OPAQUE canvas cleared to deep space — additive glow
    // needs a dark backdrop, and the composer's bloom pass writes junk alpha.
    // Mini mode: TRANSPARENT canvas (no composer, direct render) so the head
    // floats over whatever page is behind it; additive fragments carry their
    // own alpha (glow), which composites correctly without bloom.
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas, antialias: true, preserveDrawingBuffer: true,
      alpha: this.mini,
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.setClearColor(BG, this.mini ? 0 : 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, w / h, 0.1, 100);
    this.camera.position.set(0, 0, this.mini ? 3.2 : 4.4);

    const look = LOOK[this.mini ? 'mini' : 'big'];
    const pal = this.mini ? this.theme.mini : this.theme;
    this.uniforms = {
      uTime: { value: 0 }, uPulse: { value: 0 },
      uGain: { value: look.gain },
      uFres: { value: look.fres }, uDiff: { value: look.diff }, uAmb: { value: look.amb },
      uGlitch: { value: 0 },
      uColorA: { value: new THREE.Color().fromArray(pal.a) },
      uColorB: { value: new THREE.Color().fromArray(pal.b) },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    });

    this.group = new THREE.Group();
    this.scene.add(this.group);
    if (!this.mini) {
      // depth cue: distant rain digits fade into the dark
      this.scene.fog = new THREE.FogExp2(BG, 0.08);
      this._addSpace();
      this._addAmbiance();
      this._addFog();
    }
    this._addFeatures();

    // bloom makes the hologram actually glow (full-screen only — the mini
    // renders directly to keep true alpha; its glow comes from uGain + CSS
    // drop-shadow shaped by the head's silhouette)
    if (!this.mini) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), this.theme.bloom, 0.5, 0.25);
      this.composer.addPass(this.bloom);
      this.grade = new ShaderPass(GRADE);   // ember-gamut clamp + vignette, always last
      this.composer.addPass(this.grade);
    }

    // The real head loads first (instant from cache after the first parse) —
    // the sculpted stand-in ONLY appears if no valid model file exists, so the
    // user never sees the placeholder egg flash while Alfred loads.
    this.usingStandIn = false;
    this._loadRealModel(modelDir);

    this.clock = new THREE.Clock();
    this._lastTick = 0;
    this._loop = this._loop.bind(this);
    this.renderer.setAnimationLoop(this._loop);

    // Fallback tick: some environments (background/throttled tabs, embedded
    // preview panes) pause requestAnimationFrame. When rAF goes stale, this
    // low-rate timer keeps the face alive — no dependency on document.hidden.
    this._fallback = setInterval(() => {
      if (!this.disposed && performance.now() - this._lastTick > 100) this._loop();
    }, 66);
    if (typeof window !== 'undefined') window[this.mini ? '__holoMini' : '__holo'] = this; // debug handles
  }

  // Try alfred.glb, then alfred.obj. Guard hard: a missing file returns the
  // SPA's index.html with a 200 from some setups, so reject HTML and
  // empty/degenerate geometry rather than swap to junk. Only when BOTH fail
  // does the sculpted stand-in appear.
  _loadRealModel(modelDir) {
    this._modelDir = modelDir;
    if (geoCache.has(modelDir)) {
      const cached = geoCache.get(modelDir);
      this._setMesh(cached.geo, true, null, cached.frontIsPlusZ);
      return;
    }
    const notHtml = (res) => {
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || ct.includes('html')) throw new Error('no model file');
      return res;
    };
    fetch(`${modelDir}/alfred.glb`)
      .then(notHtml)
      .then((res) => res.arrayBuffer())
      .then((buf) => new Promise((resolve, reject) => {
        if (buf.byteLength < 20 || new TextDecoder().decode(buf.slice(0, 4)) !== 'glTF') {
          reject(new Error('not a glb')); return;
        }
        new GLTFLoader().parse(buf, '', (gltf) => resolve(gltf.scene), reject);
      }))
      .then((sceneRoot) => this._adoptModel(sceneRoot))
      .catch(() =>
        fetch(`${modelDir}/alfred.obj`)
          .then(notHtml)
          .then((res) => res.text())
          .then((text) => {
            if (!text || text.trimStart().startsWith('<')) throw new Error('not an obj');
            if (!/^\s*v\s/m.test(text)) throw new Error('no vertices');
            this._adoptModel(new OBJLoader().parse(text), { frontIsPlusZ: false });
          })
          .catch(() => {
            if (this.disposed) return;
            this.usingStandIn = true;
            const standIn = buildStandInHead();
            this._setMesh(standIn.geometry, false, standIn.anchors);
          })
      );
  }

  _adoptModel(root, { frontIsPlusZ = true } = {}) {
    // Merge EVERY mesh primitive with its node transforms BAKED IN. Two traps
    // live here: (1) Sketchfab exports carry the Z-up→Y-up rotation on the
    // scene node, not the vertices; (2) big meshes get SPLIT into ~65k-vertex
    // primitives (16-bit index limit) — taking just one leaves holes shaped
    // like continents across the face.
    root.updateMatrixWorld(true);
    const parts = [];
    root.traverse((c) => {
      if (!c.isMesh || !c.geometry?.attributes?.position) return;
      let g = c.geometry.clone().applyMatrix4(c.matrixWorld);
      for (const name of Object.keys(g.attributes)) {
        if (name !== 'position') g.deleteAttribute(name);
      }
      if (g.index) g = g.toNonIndexed();
      parts.push(g);
    });
    if (!parts.length) return;
    let geo = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
    // The hologram shader lives on normals. Authored normals from decimated
    // exports are seam-split at UV islands and chunk borders (patchwork glow),
    // so rebuild them: weld the split verts, then smooth normals — and if they
    // end up pointing inward (mirrored transform / reversed winding), flip the
    // winding and redo.
    geo = mergeVertices(geo, 1e-4);
    if (geo.attributes.position.count <= 100) return;
    geo = this._keepLargestShell(geo);
    geo.computeVertexNormals();
    this._ensureOutwardNormals(geo);
    geoCache.set(this._modelDir, { geo, frontIsPlusZ });
    if (this.disposed) return;
    this.usingStandIn = false;
    this._setMesh(geo, true, null, frontIsPlusZ);
  }

  // Keep only the biggest connected component. The Alfred sculpt carries two
  // separate eyeball sphere shells behind the lids ("the balls") — this drops
  // them (and any other satellite junk), leaving the lids with hollow sockets.
  _keepLargestShell(geo) {
    if (!geo.index) return geo;
    const n = geo.attributes.position.count;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (a) => {
      while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
      return a;
    };
    const idx = geo.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = find(idx[i]);
      const b = find(idx[i + 1]);
      const c = find(idx[i + 2]);
      if (a !== b) parent[a] = b;
      if (c !== find(b)) parent[find(c)] = find(b);
    }
    const counts = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      counts.set(r, (counts.get(r) || 0) + 1);
    }
    let bigRoot = null, bigCount = 0;
    for (const [r, c] of counts) if (c > bigCount) { bigCount = c; bigRoot = r; }
    if (counts.size === 1) return geo;
    const keep = [];
    for (let i = 0; i < idx.length; i += 3) {
      if (find(idx[i]) === bigRoot) keep.push(idx[i], idx[i + 1], idx[i + 2]);
    }
    geo.setIndex(keep);
    return geo;
  }

  _ensureOutwardNormals(geo) {
    const pos = geo.attributes.position, nor = geo.attributes.normal;
    geo.computeBoundingBox();
    const c = new THREE.Vector3();
    geo.boundingBox.getCenter(c);
    let s = 0;
    const step = Math.max(1, Math.floor(pos.count / 500));
    for (let i = 0; i < pos.count; i += step) {
      s += (pos.getX(i) - c.x) * nor.getX(i)
         + (pos.getY(i) - c.y) * nor.getY(i)
         + (pos.getZ(i) - c.z) * nor.getZ(i);
    }
    if (s < 0 && geo.index) {
      const idx = geo.index.array;
      for (let i = 0; i < idx.length; i += 3) {
        const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t;
      }
      geo.computeVertexNormals();
    }
  }

  _setMesh(geometry, isRealModel = false, anchors = null, frontIsPlusZ = true) {
    if (this.mesh) {
      this.group.remove(this.mesh);
      if (this.depthMask) this.group.remove(this.depthMask);
      this.mesh.geometry.dispose(); // shared with the depth mask — dispose once
    }
    const g = geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    g.computeBoundingBox();
    const bb = g.boundingBox;
    const center = new THREE.Vector3(); bb.getCenter(center);
    const size = new THREE.Vector3(); bb.getSize(size);
    g.translate(-center.x, -center.y, -center.z);          // center at origin
    const scale = HEAD_HEIGHT / (size.y || 1);             // normalize height
    g.scale(scale, scale, scale);
    g.computeBoundingBox();
    this.mesh = new THREE.Mesh(g, this.material);
    // GLB with baked node transforms faces the camera already (+Z, glTF
    // convention). A raw ZBrush OBJ has no such guarantee — turn it around by
    // default; tune here if a future model loads sideways.
    if (isRealModel && !frontIsPlusZ) this.mesh.rotation.set(0, Math.PI, 0);
    this.group.add(this.mesh);

    // Invisible depth pre-pass (opaque, colorWrite off → drawn before every
    // transparent object): rain and fog behind the head get depth-culled, so
    // they read as BEHIND him instead of glowing through the face.
    // polygonOffset pushes the mask a hair deeper than the visible face —
    // without it the two same-geometry passes z-fight into dark speckles
    // (the face shader multiplies view*model per-vertex; the mask uses the
    // fused modelViewMatrix, and the rounding differs).
    if (!this.maskMaterial) {
      this.maskMaterial = new THREE.MeshBasicMaterial({
        colorWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
      });
    }
    this.depthMask = new THREE.Mesh(g, this.maskMaterial);
    this.depthMask.rotation.copy(this.mesh.rotation);
    this.group.add(this.depthMask);

    // The mouth-slit overlay only makes sense on the stand-in — a real head
    // has its own lips.
    this.features.visible = !isRealModel;
    if (anchors) {
      this.mouthSlit.position.copy(anchors.mouth).sub(center).multiplyScalar(scale);
      this.mouthSlit.scale.set(1, 1, 1);
    }
  }

  _addFeatures() {
    this.features = new THREE.Group();
    // Mouth slit: a thin horizontal capsule that parts with the voice.
    // (No eye overlays — removed by request.)
    this.mouthMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().fromArray(this.theme.b),
      transparent: true, opacity: 0.22,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const slit = new THREE.CapsuleGeometry(0.016, 0.30, 6, 12);
    slit.rotateZ(Math.PI / 2);                             // capsule is y-aligned by default
    this.mouthSlit = new THREE.Mesh(slit, this.mouthMat);
    this.features.add(this.mouthSlit);
    this.group.add(this.features);
  }

  // Deep-space backdrop (big mode only): ember-tinted starfield in three
  // shimmering parallax layers, a distant city skyline in silhouette with lit
  // amber windows and beacon-topped towers, a horizon glow behind it, and the
  // occasional shooting star. Everything here sits far behind the head and
  // rain — negative renderOrder draws it first, the head's depth pre-pass
  // culls whatever falls behind him, and `fog: false` keeps the far layers
  // from being swallowed by the scene's FogExp2 depth cue.
  _addSpace() {
    this.space = { starLayers: [], planes: [], shoot: null };

    // --- stars: soft radial dot sprite, three layers at different depths ----
    const dot = document.createElement('canvas');
    dot.width = dot.height = 32;
    {
      const g = dot.getContext('2d');
      const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 32, 32);
    }
    const dotTex = new THREE.CanvasTexture(dot);
    this.starGroup = new THREE.Group();
    this.starGroup.position.z = -11;
    const mkStars = (N, size, color, base, rate, phase) => {
      const pos = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        pos[i * 3] = (Math.random() - 0.5) * 30;
        pos[i * 3 + 1] = (Math.random() - 0.5) * 16;
        pos[i * 3 + 2] = (Math.random() - 0.5) * 4;
      }
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        map: dotTex, color: new THREE.Color(...color), size,
        transparent: true, opacity: base,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      });
      const points = new THREE.Points(pg, mat);
      points.renderOrder = -5;
      this.starGroup.add(points);
      this.space.starLayers.push({ points, base, rate, phase });
    };
    mkStars(260, 0.05, [1.0, 0.52, 0.26], 0.5, 1.7, 0.0);   // dust
    mkStars(130, 0.09, [1.0, 0.62, 0.36], 0.7, 1.1, 2.1);   // mid
    mkStars(45, 0.15, [1.0, 0.72, 0.50], 0.95, 2.3, 4.2);   // bright sparse
    this.scene.add(this.starGroup);

    // --- horizon glow: the city's light pollution, low and warm ------------
    const glowCanvas = document.createElement('canvas');
    glowCanvas.width = 64; glowCanvas.height = 256;
    {
      const g = glowCanvas.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.65, 'rgba(255,255,255,0.14)');
      grad.addColorStop(1, 'rgba(255,255,255,0.8)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 256);
    }
    const mkPlane = (tex, wUnits, hUnits, y, z, opts) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(wUnits, hUnits),
        new THREE.MeshBasicMaterial({
          map: tex, transparent: true, depthWrite: false, fog: false, ...opts,
        })
      );
      m.position.set(0, y, z);
      this.space.planes.push(m);
      this.scene.add(m);
      return m;
    };
    const glow = mkPlane(new THREE.CanvasTexture(glowCanvas), 26, 3.5, -1.25, -7.8, {
      color: new THREE.Color(0.85, 0.16, 0.05), opacity: 0.38,
      blending: THREE.AdditiveBlending,
    });
    glow.renderOrder = -4;

    // --- skyline: two silhouette layers + landmark easter eggs -------------
    const skylineTex = (near) => {
      const c = document.createElement('canvas');
      c.width = 2048; c.height = 256;
      const g = c.getContext('2d');
      const body = near ? '#080304' : '#120607';
      let x = 0;
      while (x < 2048) {                               // random filler pass
        const w = near ? 40 + Math.random() * 70 : 26 + Math.random() * 50;
        let h = near ? 46 + Math.random() * 110 : 26 + Math.random() * 66;
        // "harbor gap": keep the near layer low around center canvas x so the
        // far layer's Statue of Liberty reads through under the chin
        if (near && x + w / 2 > 945 && x + w / 2 < 1090) h = Math.min(h, 55);
        const top = 256 - h;
        g.fillStyle = body;
        g.fillRect(x, top, w, h);
        if (near && Math.random() < 0.18) {           // antenna + warning beacon
          const ax = x + w / 2;
          g.fillRect(ax - 1, top - 14, 2, 14);
          g.fillStyle = '#ff3b1f';
          g.fillRect(ax - 2, top - 18, 4, 4);
        }
        if (near) drawWindows(g, x, top + 8, w);
        x += w + (near ? 2 + Math.random() * 8 : 1 + Math.random() * 5);
      }
      // landmarks paint over the filler (opaque body fill covers its windows)
      if (near) {
        drawRookTower(g, body, 680);                   // chess
        drawBillboard(g, body, 748, artPorsche);       // Porsche 911
        drawEmpireState(g, body, 856);                 // NYC
        drawStarkTower(g, body, 1080);                 // Marvel
        drawBillboard(g, body, 1188, artDog);          // dog
        drawRail(g, body);                             // elevated train deck
      } else {
        drawLiberty(g, body, 975, 1.6);                // NYC — in the harbor gap under the chin
      }
      return new THREE.CanvasTexture(c);
    };
    // plane sizes keep the 8:1 canvas aspect so windows don't stretch; y was
    // raised in v0.49 (user: skyline sat too low) — rooflines now reach the
    // bottom ~25–30% of the frame
    const far = mkPlane(skylineTex(false), 26, 3.25, -1.7, -7.0, { opacity: 0.9 });
    far.renderOrder = -3;
    const nearPlane = mkPlane(skylineTex(true), 26, 3.25, -1.5, -5.5, { opacity: 1 });
    nearPlane.renderOrder = -2;

    // --- bat-signal (v0.50, eyeball-verified): ambient haze + a soft
    // blurred beam rising from the lower-right to the disc, bat cut out.
    // The blur + along-beam gradient is what makes it blend into the sky
    // instead of reading as a pasted trapezoid.
    const bat = document.createElement('canvas');
    bat.width = bat.height = 512;
    {
      const g = bat.getContext('2d');
      const cx = 210, cy = 150, R = 95;
      const hz = g.createRadialGradient(cx, cy, 0, cx, cy, 240);
      hz.addColorStop(0, 'rgba(255,255,255,0.10)');
      hz.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = hz;
      g.fillRect(0, 0, 512, 512);
      const sx = 470, sy = 508;                        // beam source, off toward the city
      const len = Math.hypot(cx - sx, cy - sy);
      g.save();
      g.translate(sx, sy);
      g.rotate(Math.atan2(cy - sy, cx - sx));
      g.filter = 'blur(9px)';
      const beam = g.createLinearGradient(0, 0, len, 0);
      beam.addColorStop(0, 'rgba(255,255,255,0.05)');
      beam.addColorStop(0.75, 'rgba(255,255,255,0.16)');
      beam.addColorStop(1, 'rgba(255,255,255,0.30)');
      g.fillStyle = beam;
      g.beginPath();
      g.moveTo(0, -12); g.lineTo(len, -R * 0.82); g.lineTo(len, R * 0.82); g.lineTo(0, 12);
      g.closePath(); g.fill();
      g.filter = 'none';
      g.restore();
      const disc = g.createRadialGradient(cx, cy, 0, cx, cy, R);
      disc.addColorStop(0, 'rgba(255,255,255,0.95)');
      disc.addColorStop(0.72, 'rgba(255,255,255,0.45)');
      disc.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = disc;
      g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
      g.save(); g.translate(cx, cy); g.scale(78, 78);
      g.filter = 'blur(1px)';
      g.fillStyle = 'rgba(6,2,3,0.96)';
      batSilhouette(g);
      g.fill();
      g.filter = 'none';
      g.restore();
    }
    const batPlane = mkPlane(new THREE.CanvasTexture(bat), 3.2, 3.2, 1.7, -10.2, {
      color: new THREE.Color(1.0, 0.55, 0.28), opacity: 0.34,
      blending: THREE.AdditiveBlending,
    });
    batPlane.position.x = -3.4;
    batPlane.renderOrder = -4;
    this.space.bat = batPlane;

    // --- elevated train: 4 cars, lit windows, headlight leading left -------
    const trainCanvas = document.createElement('canvas');
    trainCanvas.width = 512; trainCanvas.height = 40;
    {
      const g = trainCanvas.getContext('2d');
      let tx = 6;
      for (let car = 0; car < 4; car++) {
        g.fillStyle = '#0b0405';
        g.fillRect(tx, 10, 112, 24);
        g.fillRect(tx + 8, 34, 12, 4);
        g.fillRect(tx + 92, 34, 12, 4);
        g.fillStyle = '#ffab5e';
        for (let wi = 0; wi < 6; wi++) {
          g.globalAlpha = 0.75 + Math.random() * 0.25;
          g.fillRect(tx + 10 + wi * 17, 16, 10, 9);
        }
        g.globalAlpha = 1;
        tx += 122;
      }
      g.fillStyle = '#ffd9a0';
      g.fillRect(2, 20, 4, 6);
    }
    // deck world y: nearPlane centerY + (0.5 − RAIL_DECK_Y/256)·3.25 ≈ −1.63;
    // the car body's bottom margin puts the mesh center at ≈ deck + 0.13
    const trainMesh = mkPlane(new THREE.CanvasTexture(trainCanvas), 3.6, 0.28, -1.50, -5.45, { opacity: 1 });
    trainMesh.renderOrder = -1;
    trainMesh.visible = false;
    this.space.train = { mesh: trainMesh, t: -(6 + Math.random() * 10), dur: 13 };

    // (the blimp that used to drift here was cut in v0.50 — user disliked it)

    // --- shooting star: a rare streak across the upper sky -----------------
    const streak = document.createElement('canvas');
    streak.width = 128; streak.height = 16;
    {
      const g = streak.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 128, 0);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.7, 'rgba(255,255,255,0.55)');
      grad.addColorStop(1, 'rgba(255,255,255,1)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 16);
    }
    const shootMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.3, 0.05),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(streak),
        color: new THREE.Color(1.0, 0.6, 0.35),
        transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      })
    );
    shootMesh.renderOrder = -4;
    shootMesh.visible = false;
    this.scene.add(shootMesh);
    this.space.shoot = { mesh: shootMesh, t: 0, dur: 1, x0: 0, y0: 0, dx: 0, dy: 0 };
    this._resetShoot();
  }

  // Re-arm the shooting star: a random shallow downward path in the upper
  // sky, fired after a 6–18 s quiet gap.
  _resetShoot() {
    const sh = this.space.shoot;
    sh.t = -(6 + Math.random() * 12);
    sh.dur = 0.55 + Math.random() * 0.35;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const ang = -(0.2 + Math.random() * 0.35);
    const len = 4 + Math.random() * 3;
    sh.x0 = -dir * (2 + Math.random() * 4);
    sh.y0 = 1.6 + Math.random() * 2.0;
    sh.dx = dir * Math.cos(ang) * len;
    sh.dy = Math.sin(ang) * len;
    sh.mesh.position.z = -9.5;
    sh.mesh.rotation.z = Math.atan2(sh.dy, sh.dx); // bright head of the streak leads
    sh.mesh.visible = false;
  }

  _addAmbiance() {
    // Matrix-style digit rain behind the head: two point clouds (one drawn as
    // "1", one as "0") falling at per-particle speeds and wrapping.
    const glyph = (char) => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d');
      g.font = 'bold 52px "Courier New", monospace';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#fff';
      g.fillText(char, 32, 36);
      return new THREE.CanvasTexture(c);
    };
    this.rain = [];
    for (const char of ['1', '0']) {
      const N = 110;
      const pos = new Float32Array(N * 3);
      const speeds = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        pos[i * 3] = (Math.random() - 0.5) * 10;
        pos[i * 3 + 1] = (Math.random() - 0.5) * 8;
        pos[i * 3 + 2] = -1.5 - Math.random() * 6;
        speeds[i] = 0.25 + Math.random() * 0.75;
      }
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        map: glyph(char), color: new THREE.Color().fromArray(this.theme.b),
        size: 0.55, transparent: true, opacity: 0.7,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const points = new THREE.Points(pg, mat);
      this.rain.push({ points, speeds });
      this.scene.add(points);
    }
  }

  // Soft radial haze floating behind the head; the depth mask keeps it there.
  _addFog() {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.28)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(c);
    this.fogLayers = [];
    const mk = (scale, z, opacity, tint) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(scale, scale),
        new THREE.MeshBasicMaterial({
          map: tex, color: new THREE.Color().fromArray(tint),
          transparent: true, opacity, blending: THREE.AdditiveBlending,
          depthWrite: false, fog: false,
        })
      );
      m.position.z = z;
      this.fogLayers.push(m);
      this.scene.add(m);
    };
    // deep-dark: barely-there red mist so the BG stays near-black
    mk(7.5, -3.0, 0.10, this.theme.fog[0]);
    mk(11, -4.5, 0.055, this.theme.fog[1]);
  }

  /** Recolor in place — theme flips must NOT rebuild the renderer (that would
      re-parse the model and flash the stand-in "loading head"). */
  setTheme(name) {
    const t = THEMES[name] || THEMES.ember;
    this.theme = t;
    const pal = this.mini ? t.mini : t;
    this.uniforms.uColorA.value.fromArray(pal.a);
    this.uniforms.uColorB.value.fromArray(pal.b);
    // bloom strength is owned by the _loop lerp (listening glow)
    this.mouthMat.color.fromArray(pal.b);
    for (const r of this.rain) r.points.material.color.fromArray(t.b);
    this.fogLayers.forEach((f, i) => f.material.color.fromArray(t.fog[i] || t.b));
  }

  setState(s) { if (s && s !== this.state) { this.state = s; this._stateGlitch = 1; } }
  setLevel(x) { this.level = Math.max(0, Math.min(1, x || 0)); }
  setPointer(x, y) { this.pointer.x = x; this.pointer.y = y; }

  _loop() {
    if (this.disposed) return;
    this._lastTick = performance.now();
    // ORDER MATTERS: getElapsedTime() internally consumes the delta, so it
    // must not run before getDelta() — that left dt ≈ 0 every frame and froze
    // all dt-based motion (mouth lerp, sway, rain) in real tabs.
    const dt = Math.min(0.05, this.clock.getDelta());
    const t = this.clock.elapsedTime;
    this.uniforms.uTime.value = t;

    // smooth the audio level; speaking drives the mouth, listening a little
    // (voice level no longer drives any facial motion — user wants a still face)
    this._level += (this.level - this._level) * Math.min(1, dt * 14);

    // breathing / thinking pulse
    const pulseSpeed = this.state === 'thinking' ? 4.2 : 1.4;
    this._pulse = 0.5 + 0.5 * Math.sin(t * pulseSpeed);
    this.uniforms.uPulse.value = this.state === 'idle' || this.state === 'thinking' ? this._pulse : 1;

    // the face is fully static by design — no blink, no mouth motion

    // glitch envelope on state changes
    this._stateGlitch *= Math.pow(0.02, dt);
    this.uniforms.uGlitch.value = this._stateGlitch * 0.8;

    // Stare at the cursor (fast, wide follow) + a whisper of idle sway.
    // Signs: pointer.y is +1 at the BOTTOM of the screen; +X rotation pitches
    // the face DOWN (right-hand rule: +Z front rotates toward -Y). The old
    // -pointer.y here made him look up when the cursor went down — inverted.
    const targetRotY = this.pointer.x * 0.62 + Math.sin(t * 0.5) * 0.02;
    const targetRotX = this.pointer.y * 0.45 + Math.sin(t * 0.37) * 0.015;
    this.group.rotation.y += (targetRotY - this.group.rotation.y) * Math.min(1, dt * 8);
    this.group.rotation.x += (targetRotX - this.group.rotation.x) * Math.min(1, dt * 8);

    // glow while listening (hot mic): bloom breathes up, eases back after
    if (this.bloom) {
      const bloomTarget = this.theme.bloom * (this.state === 'listening' ? 1.9 : 1);
      this.bloom.strength += (bloomTarget - this.bloom.strength) * Math.min(1, dt * 5);
    }
    const breathe = 1 + Math.sin(t * 1.4) * 0.006;
    this.group.scale.setScalar(breathe);

    // fog drifts slowly behind the head
    if (this.fogLayers.length) {
      this.fogLayers[0].position.x = Math.sin(t * 0.07) * 0.5;
      this.fogLayers[0].position.y = Math.sin(t * 0.05) * 0.3;
      this.fogLayers[1].position.x = Math.cos(t * 0.045) * 0.7;
    }

    // stars shimmer (per-layer opacity breathe) and drift almost imperceptibly
    if (this.space) {
      for (const l of this.space.starLayers) {
        l.points.material.opacity = l.base * (0.72 + 0.28 * Math.sin(t * l.rate + l.phase));
      }
      this.starGroup.rotation.z = Math.sin(t * 0.01) * 0.03; // oscillate — a spin would rotate the field's bounds out of wide frames
      this.starGroup.position.x = Math.sin(t * 0.02) * 0.25;

      // shooting star: long quiet gap, then a sub-second streak
      const sh = this.space.shoot;
      sh.t += dt;
      if (sh.t >= 0) {
        const p = sh.t / sh.dur;
        if (p >= 1) this._resetShoot();
        else {
          sh.mesh.visible = true;
          sh.mesh.position.x = sh.x0 + sh.dx * p;
          sh.mesh.position.y = sh.y0 + sh.dy * p;
          sh.mesh.material.opacity = Math.sin(Math.PI * p) * 0.9;
        }
      }

      // elevated train: crosses the whole city, then a long quiet gap
      const tr = this.space.train;
      tr.t += dt;
      if (tr.t >= 0) {
        const p = tr.t / tr.dur;
        if (p >= 1) {
          tr.t = -(14 + Math.random() * 22);
          tr.mesh.visible = false;
        } else {
          tr.mesh.visible = true;
          tr.mesh.position.x = 15.5 - 31 * p;   // headlight leads, right → left
        }
      }

      // bat-signal breathes against the clouds
      this.space.bat.material.opacity = 0.30 + 0.06 * Math.sin(t * 0.7);
    }

    // digit rain falls and wraps
    for (const r of this.rain) {
      const arr = r.points.geometry.attributes.position.array;
      for (let i = 0; i < r.speeds.length; i++) {
        arr[i * 3 + 1] -= r.speeds[i] * dt;
        if (arr[i * 3 + 1] < -4) arr[i * 3 + 1] += 8;
      }
      r.points.geometry.attributes.position.needsUpdate = true;
    }

    if (this.mini) this.renderer.render(this.scene, this.camera);
    else this.composer.render();
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
  }

  dispose() {
    this.disposed = true;
    clearInterval(this._fallback);
    this.renderer.setAnimationLoop(null);
    this.material.dispose();
    this.mesh?.geometry.dispose();
    this.mouthSlit?.geometry.dispose();
    this.mouthMat?.dispose();
    for (const r of this.rain || []) {
      r.points.geometry.dispose();
      r.points.material.map?.dispose();
      r.points.material.dispose();
    }
    for (const f of this.fogLayers || []) {
      f.geometry.dispose();
      f.material.map?.dispose();
      f.material.dispose();
    }
    if (this.space) {
      for (const l of this.space.starLayers) {
        l.points.geometry.dispose();
        l.points.material.map?.dispose();
        l.points.material.dispose();
      }
      for (const m of [...this.space.planes, this.space.shoot.mesh]) {
        m.geometry.dispose();
        m.material.map?.dispose();
        m.material.dispose();
      }
    }
    this.maskMaterial?.dispose();
    this.composer?.dispose?.();
    this.renderer.dispose();
  }
}
