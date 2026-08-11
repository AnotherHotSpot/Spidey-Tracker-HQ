// Face → signature, entirely in the browser. Nothing here ever leaves the tab
// except a Float32Array of ratios; no frame, no landmark set, no image is sent
// to the server or written to disk (see backend/os/lock.js for the other half).
//
// THE SIGNATURE
//
// A vector of pairwise distances between a fixed set of skeletal landmarks,
// each divided by the inter-ocular distance.
//
// Why pairwise distances rather than the landmark coordinates themselves: a
// distance between two points does not change when the head moves across the
// frame or tilts in-plane, so the signature is translation- and rotation-
// invariant for free — no alignment step, nothing to get subtly wrong. Dividing
// by inter-ocular distance adds scale invariance, so sitting closer to or
// further from the camera does not change the result.
//
// What that leaves uncorrected is out-of-plane rotation (turning or nodding),
// because those genuinely change the projected geometry. Rather than model it,
// isFrontal() below simply refuses frames that are not close to head-on — at
// both enrollment and unlock, so the two are always compared like for like.
//
// The chosen points are bone structure — jaw, skull outline, eye corners, nose
// bridge, brow ridge — and deliberately exclude the lips, eyelids and anything
// else that moves with expression. A smile should not stop you logging in.
import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';

// Served by HQ itself (server.js's /models/ route), never a CDN — the lock
// screen has to work with the network off. Staged by `npm run os:face-model`.
const WASM_PATH = '/models/face/wasm';
const TASK_PATH = '/models/face/face_landmarker.task';

// MediaPipe canonical indices. Face oval + eye corners + nose bridge + brow —
// the parts of a face that are shaped by the skull rather than by mood.
const STABLE_POINTS = [
  // face oval (skull outline / jaw)
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365,
  379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93,
  234, 127, 162, 21, 54, 103, 67, 109,
  // eye corners (inner + outer, both sides)
  33, 133, 362, 263,
  // nose bridge and tip
  168, 6, 197, 195, 4, 1,
  // brow ridge
  70, 105, 334, 300,
  // cheekbones
  116, 345,
];

// Inter-ocular reference: outer corner of each eye.
const EYE_L = 33;
const EYE_R = 263;

let landmarkerPromise = null;

/**
 * Load the model once per tab. Returns a FaceLandmarker in IMAGE mode — we feed
 * it discrete frames on demand rather than running a live VIDEO stream, because
 * the lock screen samples a handful of frames over a couple of seconds and has
 * no reason to burn a GPU loop in between.
 */
export function loadFaceLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
      return FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: TASK_PATH, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        // Blendshapes drive the blink-liveness check; the transformation matrix
        // drives the frontal-pose gate. Both are why we can do better than
        // "there is a face-shaped thing in front of the camera".
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
    })().catch((e) => {
      landmarkerPromise = null; // let a later attempt retry rather than wedge
      throw e;
    });
  }
  return landmarkerPromise;
}

/** Free the model (called when the lock screen unmounts). */
export async function closeFaceLandmarker() {
  if (!landmarkerPromise) return;
  const p = landmarkerPromise;
  landmarkerPromise = null;
  try { (await p).close(); } catch { /* already gone */ }
}

/**
 * Is the head close enough to head-on to compare?
 *
 * The 4x4 facial transformation matrix is column-major; its upper-left 3x3 is
 * the rotation. Column 2 is the face's forward axis, so how much of that axis
 * still points at the camera (its z component) is a direct measure of how
 * square-on the user is: 1.0 is perfectly frontal, and it falls off as they
 * turn or nod. 0.86 is roughly 30 degrees of combined yaw and pitch — enough
 * freedom to feel natural, tight enough that the projected geometry is stable.
 */
export function isFrontal(matrix, minFacing = 0.86) {
  const m = matrix?.data ?? matrix;
  if (!m || m.length < 16) return false;
  return Math.abs(m[10]) >= minFacing;
}

/** Peak eye-closure across both eyes for one frame, 0..1. */
export function blinkScore(blendshapes) {
  const cats = blendshapes?.categories;
  if (!cats) return 0;
  let l = 0;
  let r = 0;
  for (const c of cats) {
    if (c.categoryName === 'eyeBlinkLeft') l = c.score;
    else if (c.categoryName === 'eyeBlinkRight') r = c.score;
  }
  // Both eyes, so a wink or one-sided squint does not read as a blink.
  return Math.min(l, r);
}

/**
 * Landmarks → signature. `aspect` is the source video's width/height: MediaPipe
 * normalizes both axes to 0..1 independently, so on a non-square frame x and y
 * are in different units and every distance would be skewed by the webcam's
 * aspect ratio. Undoing that first is what makes the numbers comparable across
 * devices and window sizes.
 *
 * Returns null when the face is missing points (partially out of frame).
 */
export function signatureFromLandmarks(landmarks, aspect = 1) {
  if (!landmarks || landmarks.length < 468) return null;

  const pts = [];
  for (const idx of STABLE_POINTS) {
    const p = landmarks[idx];
    if (!p) return null;
    pts.push([p.x * aspect, p.y]);
  }

  const el = landmarks[EYE_L];
  const er = landmarks[EYE_R];
  if (!el || !er) return null;
  const iod = Math.hypot((er.x - el.x) * aspect, er.y - el.y);
  // A face this small in frame carries too little precision to be worth
  // matching — better to ask the user to come closer than to guess.
  if (!(iod > 0.02)) return null;

  const n = pts.length;
  const out = new Float32Array((n * (n - 1)) / 2);
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      out[k++] = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) / iod;
    }
  }
  return out;
}

/**
 * Run one frame through the model.
 * Returns { signature, frontal, blink } — or null when no face was found.
 */
export async function readFrame(video, timestampMs) {
  const landmarker = await loadFaceLandmarker();
  const res = landmarker.detectForVideo(video, timestampMs);
  const lm = res?.faceLandmarks?.[0];
  if (!lm) return null;
  const aspect = (video.videoWidth || 1) / (video.videoHeight || 1);
  return {
    signature: signatureFromLandmarks(lm, aspect),
    frontal: isFrontal(res.facialTransformationMatrixes?.[0]),
    blink: blinkScore(res.faceBlendshapes?.[0]),
  };
}

export { STABLE_POINTS };
