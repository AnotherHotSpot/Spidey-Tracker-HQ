// The Spidey stage (v1.1.0): a COMIC-BOOK PANEL — flat Ben-Day halftone,
// radiating action lines and a thick ink border, with a cel-shaded Spider-Man
// standing in the middle of it. Replaces the earlier PBR character stage.
//
// One GLB, served from /models/ (gitignored — supply your own):
//   spidey.glb — a low-poly (~1.9k tri) comic Spider-Man. Materials are
//                KHR_materials_unlit, i.e. plain MeshBasicMaterial: the comic
//                shading is PAINTED INTO THE TEXTURE. That is the whole look —
//                do NOT add lights, IBL, tone mapping or shadows here, they
//                only muddy flat art. The stage has no lights at all on purpose.
//
// The model is STATIC: no skeleton, no morph targets, no animations. There is
// no mouth to drive, so LIP SYNC IS IMPOSSIBLE — every bit of life on screen is
// procedural:
//   * breathing    — a slow vertical squash/stretch + bob, always on
//   * sway + look  — he turns toward the pointer and drifts on a slow sine
//   * speaking     — energy (uBoost) flares the action lines, tightens the
//                    halftone and gives him a per-syllable scale pulse
// An inverted-hull ink outline (BackSide, normals extruded in VIEW space) is
// what sells the comic read on a mesh this low-poly — without it he looks like
// flat clip art.
//
// Colors are the app's Spidey Tracker tokens (app/globals.css): panel navy
// #0e1c3b / #16294f, deep #041028, Spidey red #ec5147, frame teal #3997bb,
// ink #1e1e14. Keep them in sync if the skin ever moves.
//
// Drivers from React each frame: setState(idle|listening|thinking|speaking)
// and setLevel(0..1) (smoothed here). setTheme is a no-op kept for API compat.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// --- tunables (adjust these first when reframing the shot) -------------------
const CHAR = {
  url: '/models/spidey.glb',
  height: 1.8,          // normalized world height (feet y=0, crown y=1.8)
  offset: [0, 0, 0],    // nudge after centering, if he sits off-axis
  yaw: 0,               // he already faces +z
  outline: 0.012,       // ink outline thickness, WORLD units (view-space extrude)
};
const CAM = {
  fov: 32,
  pos: [0, 0.95, 4.05],      // full body, slight eye-level framing
  target: [0, 0.95, 0],
  attnZoom: 0.35,            // lean-in when listening/speaking
};
// Panel palette, straight sRGB (this stage does no tone mapping — see _init).
const PANEL = {
  deep: 0x041028,
  mid: 0x16294f,
  red: 0xec5147,
  teal: 0x3997bb,
  ink: 0x1e1e14,
};

// Parsed-GLB cache: kept per URL for the life of the tab; instances clone out
// of the cache and never dispose shared geometry — same policy as ever.
const gltfCache = new Map();
function loadGlbCached(url) {
  if (!gltfCache.has(url)) {
    gltfCache.set(url, fetch(url)
      .then((res) => {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || ct.includes('html')) throw new Error('no model file');
        return res.arrayBuffer();
      })
      .then((buf) => new Promise((resolve, reject) => {
        if (buf.byteLength < 20 || new TextDecoder().decode(buf.slice(0, 4)) !== 'glTF') {
          reject(new Error('not a glb')); return;
        }
        new GLTFLoader().parse(buf, '', resolve, reject);
      }))
      .catch((err) => { gltfCache.delete(url); throw err; }));
  }
  return gltfCache.get(url);
}

// --- the comic panel backdrop ------------------------------------------------
// A full-screen quad in its own ortho pass, so the panel always fills the
// viewport no matter the aspect — no plane-sizing math against the frustum.
const panelVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const panelFrag = /* glsl */ `
  uniform float uTime;
  uniform float uBoost;      // 0..1 — voice/attention energy
  uniform vec2  uRes;
  uniform vec3  uDeep;
  uniform vec3  uMid;
  uniform vec3  uRed;
  uniform vec3  uTeal;
  uniform vec3  uInk;
  varying vec2 vUv;

  // Ben-Day dots: a rotated square lattice, dot radius driven by "amount".
  // (No backticks in here — this whole shader is a JS template literal.)
  // Rotating the lattice (not the UV) keeps the dots circular under aspect
  // correction, which is what makes it read as print rather than a screen door.
  float halftone(vec2 p, float cells, float amount) {
    float a = 0.4363; // ~25deg, the classic magenta screen angle
    mat2 rot = mat2(cos(a), -sin(a), sin(a), cos(a));
    vec2 g = rot * p * cells;
    vec2 f = fract(g) - 0.5;
    float r = sqrt(max(amount, 0.0)) * 0.62;   // area-linear, so ramps read evenly
    return smoothstep(r, r - 0.09, length(f)); // 1 inside the dot
  }

  void main() {
    // aspect-corrected, origin-at-center coords
    vec2 p = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
    float rad = length(p);

    // 1. base wash: lighter navy in the middle, falling off to near-black,
    //    plus a tighter hot halo right behind the figure so he sits ON
    //    something instead of floating in a black void.
    float core = 1.0 - smoothstep(0.05, 0.95, rad);
    float hot  = 1.0 - smoothstep(0.0, 0.58, rad);
    vec3 col = mix(uDeep, uMid, core);
    col = mix(col, uMid * 2.1, hot * 0.6);

    // 2. radiating action lines — the comic "impact" device. Angular sine,
    //    windowed so they start outside the figure and never cross his body.
    float ang = atan(p.y, p.x);
    float spin = uTime * 0.06;
    float lines = 0.5 + 0.5 * sin(ang * 34.0 + spin * 8.0);
    lines = pow(lines, 5.0);                       // thin spokes, wide gaps
    float band = smoothstep(0.26, 0.60, rad) * (1.0 - smoothstep(0.88, 1.20, rad));
    float flare = 0.16 + 0.70 * uBoost;            // speech throws them open
    col += uRed * lines * band * flare * 0.90;

    // 3. a second, slower teal spoke set going the other way — depth, and it
    //    ties the panel to the app's frame color instead of pure red-on-navy.
    float lines2 = pow(0.5 + 0.5 * sin(ang * 19.0 - spin * 5.0 + 1.7), 7.0);
    col += uTeal * lines2 * band * (0.10 + 0.30 * uBoost) * 0.4;

    // 4. Ben-Day dots over the whole panel, densest where the wash is light.
    //    Energy tightens the screen (smaller cells) — subtle "focus pull".
    float cells = 96.0 - 14.0 * uBoost;
    float dots = halftone(p, cells, core * 0.55 + 0.10);
    col = mix(col, col * 1.75 + uTeal * 0.07, dots * 0.45);

    // 5. vignette down to ink at the corners — gentle, or it eats the wash
    col = mix(col, uInk, smoothstep(0.68, 1.30, rad) * 0.70);

    // 6. thick ink panel border, with a hairline inner rule just inside it —
    //    the two-stroke edge is what makes it look like a printed panel.
    vec2 d = abs(vUv - 0.5) * 2.0;               // 0 center .. 1 edge
    float edge = max(d.x, d.y);
    float px = 2.0 / min(uRes.x, uRes.y);        // ~1 device px in this space
    float frame = smoothstep(1.0 - 26.0 * px, 1.0 - 24.0 * px, edge);
    float rule  = smoothstep(1.0 - 40.0 * px, 1.0 - 38.0 * px, edge)
                * (1.0 - smoothstep(1.0 - 34.0 * px, 1.0 - 32.0 * px, edge));
    col = mix(col, uInk, frame);
    col = mix(col, uTeal * 0.55, rule * 0.7);

    gl_FragColor = vec4(col, 1.0);
  }
`;

// --- ink outline (inverted hull) ---------------------------------------------
// Extruding along the normal in VIEW space keeps the line an even world-space
// thickness as he turns, and means the model's own normalize scale never
// multiplies it. Object-space extrusion pinches on this model's hard edges.
const outlineVert = /* glsl */ `
  uniform float uThick;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * vec4(mv.xyz + n * uThick, 1.0);
  }
`;
const outlineFrag = /* glsl */ `
  uniform vec3 uInk;
  void main() { gl_FragColor = vec4(uInk, 1.0); }
`;

export class HoloFace {
  constructor(canvas, _opts = {}) {
    this.canvas = canvas;
    this.state = 'idle';
    this.level = 0;        // target audio level
    this._level = 0;       // smoothed
    this._attn = 0;        // camera lean-in envelope
    this._baseScale = 1;   // the normalize scale, kept out of the breathing math
    this.pointer = { x: 0, y: 0 };
    this.disposed = false;
    this._init();
  }

  _init() {
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 600;
    // preserveDrawingBuffer stays on: canvas readback (toDataURL) is how this
    // machine verifies WebGL output — preview screenshots wedge.
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas, antialias: true, preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // NO tone mapping: flat comic ink must stay flat. ACES (what the old PBR
    // stage used) rolls the reds off toward orange and greys the panel.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = false; // backdrop pass clears, character pass doesn't

    // --- backdrop pass (ortho, full-screen quad) ----------------------------
    this.bgScene = new THREE.Scene();
    this.bgCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.panelMat = new THREE.ShaderMaterial({
      vertexShader: panelVert,
      fragmentShader: panelFrag,
      uniforms: {
        uTime: { value: 0 },
        uBoost: { value: 0 },
        uRes: { value: new THREE.Vector2(w, h) },
        uDeep: { value: new THREE.Color(PANEL.deep) },
        uMid: { value: new THREE.Color(PANEL.mid) },
        uRed: { value: new THREE.Color(PANEL.red) },
        uTeal: { value: new THREE.Color(PANEL.teal) },
        uInk: { value: new THREE.Color(PANEL.ink) },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.panelMat);
    this.bgScene.add(this.bgQuad);

    // --- character pass (perspective) --------------------------------------
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(CAM.fov, w / h, 0.05, 100);
    this.camera.position.fromArray(CAM.pos);
    this.camera.lookAt(new THREE.Vector3().fromArray(CAM.target));

    this.outlineMat = new THREE.ShaderMaterial({
      vertexShader: outlineVert,
      fragmentShader: outlineFrag,
      uniforms: {
        uThick: { value: CHAR.outline },
        uInk: { value: new THREE.Color(PANEL.ink) },
      },
      side: THREE.BackSide,
    });

    this._buildShadow();
    this._loadCharacter();

    this.clock = new THREE.Clock();
    this._lastTick = 0;
    this._loop = this._loop.bind(this);
    this.renderer.setAnimationLoop(this._loop);
    // Fallback tick: throttled tabs / embedded preview panes pause rAF; a
    // low-rate timer keeps the scene alive when that happens.
    this._fallback = setInterval(() => {
      if (!this.disposed && performance.now() - this._lastTick > 100) this._loop();
    }, 66);
    if (typeof window !== 'undefined') window.__holo = this; // debug/tuning handle
  }

  _buildShadow() {
    // A hard-edged ink ellipse under his feet. Comic art grounds a figure with
    // a drawn shadow shape, not a soft render — so this is deliberately crisp.
    const geo = new THREE.CircleGeometry(0.5, 48);
    geo.rotateX(-Math.PI / 2);
    geo.scale(1.0, 1.0, 0.42);
    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uInk;
        varying vec2 vUv;
        void main() {
          float r = length(vUv - 0.5) * 2.0;
          float a = (1.0 - smoothstep(0.72, 1.0, r)) * 0.72;
          gl_FragColor = vec4(uInk, a);
        }
      `,
      uniforms: { uInk: { value: new THREE.Color(PANEL.ink) } },
      transparent: true,
      depthWrite: false,
    });
    this.shadow = new THREE.Mesh(geo, mat);
    this.shadow.position.y = 0.002;
    this.scene.add(this.shadow);
  }

  _loadCharacter() {
    loadGlbCached(CHAR.url).then((gltf) => {
      if (this.disposed) return;
      const root = gltf.scene.clone(true);
      // Normalize height, feet on y=0, bbox centered on the axis.
      root.updateMatrixWorld(true);
      const bb = new THREE.Box3().setFromObject(root);
      const size = bb.getSize(new THREE.Vector3());
      const s = CHAR.height / (size.y || 1);
      this._baseScale = s;
      root.scale.setScalar(s);
      root.updateMatrixWorld(true);
      const bb2 = new THREE.Box3().setFromObject(root);
      const c2 = bb2.getCenter(new THREE.Vector3());
      root.position.set(
        -c2.x + CHAR.offset[0],
        -bb2.min.y + CHAR.offset[1],
        -c2.z + CHAR.offset[2],
      );

      // Ink outline: a second copy of every mesh, back faces only, pushed out
      // along the normals. Collected first and attached after the traverse, so
      // the new meshes aren't themselves traversed; parenting each outline to
      // its source mesh means they can never drift out of register.
      const pairs = [];
      root.traverse((c) => {
        if (c.isMesh) pairs.push(c);
      });
      for (const src of pairs) {
        const o = new THREE.Mesh(src.geometry, this.outlineMat);
        o.renderOrder = -1;
        src.add(o);
      }

      // Breathing/sway pivot at the feet, so the figure moves as one without
      // sliding off its shadow.
      const pivot = new THREE.Group();
      pivot.add(root);
      pivot.rotation.y = CHAR.yaw;
      this.char = pivot;
      this.charInner = root;
      this.scene.add(pivot);
    }).catch(() => { /* model missing → the empty panel, which still reads fine */ });
  }

  /** Kept for API compat — the stage has one look now. */
  setTheme() {}
  setState(s) { if (s && s !== this.state) this.state = s; }
  setLevel(x) { this.level = Math.max(0, Math.min(1, x || 0)); }
  setPointer(x, y) { this.pointer.x = x; this.pointer.y = y; }

  _loop() {
    if (this.disposed) return;
    const now = performance.now();
    this._lastTick = now;
    const dt = Math.min(0.05, this.clock.getDelta());
    const t = this.clock.elapsedTime;

    // Smooth the voice level: fast attack, slower release, so the panel snaps
    // on syllables but doesn't strobe between them.
    const rate = this.level > this._level ? 18 : 8;
    this._level += (this.level - this._level) * Math.min(1, dt * rate);

    // --- panel energy: the stage reacts, since the model itself cannot -------
    let boost;
    if (this.state === 'speaking') {
      // syllable flutter, the same envelope the old mouth morph used
      boost = this._level * (0.7 + 0.3 * Math.sin(t * 13 * Math.PI));
    } else if (this.state === 'listening') {
      boost = 0.30 + 0.06 * Math.sin(t * 2.2);
    } else if (this.state === 'thinking') {
      boost = 0.20 + 0.18 * (0.5 + 0.5 * Math.sin(t * 6.0)); // churning
    } else {
      boost = 0.08 + 0.04 * Math.sin(t * 0.8); // idle
    }
    this.panelMat.uniforms.uTime.value = t;
    this.panelMat.uniforms.uBoost.value = boost;

    // --- procedural life: breathing, sway, look-at, speech pulse -------------
    if (this.char && this.charInner) {
      const breathe = Math.sin(t * 1.15);
      // squash/stretch about the feet: y up a hair, x/z down to match, so he
      // inflates on the inhale instead of growing. Multiplied onto the
      // normalize scale, never replacing it.
      const pulse = this.state === 'speaking' ? this._level * 0.020 : 0;
      const sy = this._baseScale * (1 + breathe * 0.008 + pulse);
      const sxz = this._baseScale * (1 - breathe * 0.005 - pulse * 0.5);
      this.charInner.scale.set(sxz, sy, sxz);

      this.char.position.y = 0.012 * breathe;
      this.char.rotation.y = CHAR.yaw + 0.06 * Math.sin(t * 0.23)
        + this.pointer.x * 0.30;
      this.char.rotation.x = this.pointer.y * 0.05;
    }
    if (this.shadow) {
      // shadow tightens as he rises on the inhale
      const k = 1 - 0.03 * Math.sin(t * 1.15);
      this.shadow.scale.set(k, 1, k);
    }

    // --- camera: parallax with the pointer + lean-in while engaged ----------
    const attnTarget = (this.state === 'listening' || this.state === 'speaking') ? 1 : 0;
    this._attn += (attnTarget - this._attn) * Math.min(1, dt * 2.5);
    const drift = Math.sin(t * 0.11) * 0.02;
    this.camera.position.set(
      CAM.pos[0] + this.pointer.x * 0.10 + drift,
      CAM.pos[1] - this.pointer.y * 0.06 + Math.sin(t * 0.17) * 0.012,
      CAM.pos[2] - this._attn * CAM.attnZoom,
    );
    this.camera.lookAt(CAM.target[0], CAM.target[1], CAM.target[2]);

    this.renderer.clear();
    this.renderer.render(this.bgScene, this.bgCamera);
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.panelMat.uniforms.uRes.value.set(w, h);
  }

  dispose() {
    this.disposed = true;
    clearInterval(this._fallback);
    this.renderer.setAnimationLoop(null);
    // GLB geometry stays alive on purpose — shared with gltfCache so the next
    // /jarvis visit is instant. Per-instance resources go.
    this.bgQuad?.geometry.dispose();
    this.panelMat?.dispose();
    this.outlineMat?.dispose();
    this.shadow?.geometry.dispose();
    this.shadow?.material.dispose();
    this.renderer.dispose();
  }
}
