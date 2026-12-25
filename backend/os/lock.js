// HQ lock screen — the state machine and the crypto. The camera, the model and
// the signature maths all live in the browser (components/os/faceSignature.js);
// this module only ever sees a Float32Array of numbers and a passphrase.
//
// WHAT THIS IS, AND WHAT IT IS NOT
//
// This is a SCREEN LOCK: it stops the person who sits down at your desk while
// you are away. It is not, and cannot be, cryptographic protection of the data.
// data/hq.db stays plaintext on disk, so anyone who can copy that file has
// everything regardless of this module. Face matching from a webcam is also
// inherently weaker than a password — a landmark signature is a measurement of
// a face's geometry, and geometry is public information that walks around on
// the front of your head. The blink-liveness check in the browser raises the
// bar past a held-up photo; it does not survive a determined attacker.
//
// Three consequences that are deliberately baked in below:
//   • The passphrase is MANDATORY (enforced by NOT NULL in migration 005) and
//     always sufficient on its own. Face recognition is the convenience path,
//     never the only path — a broken webcam must never cost the user their app.
//   • The face threshold is calibrated per enrollment, not hardcoded.
//   • Enabling the lock without an enrollment is refused, not obeyed. A config
//     flag must not be able to lock someone out of their own machine.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { getOsConfig } from './config.js';
import { singleton } from '../runtime.js';
import { emit } from './events.js';

// Shared across BOTH module graphs (see backend/runtime.js). server.js's copy
// runs the request gate; Next's bundled copy serves /api/os/lock/*. A per-graph
// object would mean unlocking in the browser never unlocks the gate — the exact
// class of bug runtime.js exists to prevent.
const state = singleton('os.lock.state', () => ({
  // Locked on boot. "Lock on launch" is the whole point, and defaulting to
  // unlocked would mean a crash-restart silently opens the app.
  locked: true,
  told: false, // onLock has run for this locking
  lastActivity: Date.now(),
  unlockedBy: null,
}));

const SCRYPT_KEYLEN = 64;

function row() {
  try {
    return db.prepare('SELECT * FROM os_lock WHERE id = 1').get() ?? null;
  } catch {
    return null; // migration not applied yet (fresh DB mid-startup)
  }
}

/**
 * True once an enrollment exists. Deliberately does NOT go through row(): this
 * runs on the request gate for every single HTTP call, and pulling the face
 * signature BLOB back out of SQLite thousands of times to check a boolean would
 * be pure waste.
 */
export function isEnrolled() {
  try {
    return Boolean(db.prepare('SELECT 1 FROM os_lock WHERE id = 1').get());
  } catch {
    return false; // migration not applied yet
  }
}

function cfg() {
  const c = getOsConfig().lock || {};
  return {
    enabled: c.enabled === true,
    idle_minutes: Number.isFinite(c.idle_minutes) ? c.idle_minutes : 15,
    require_face: c.require_face === true,
  };
}

/**
 * The lock is ACTIVE only when it is both switched on and actually usable.
 * An enabled-but-unenrolled lock is treated as off: there would be no way past
 * it, and a config edit is not consent to be locked out.
 */
export function lockActive() {
  return cfg().enabled && isEnrolled();
}

/** Called when HQ locks, by hand or by itself: whatever must not go on behind it. */
export const onLock = singleton('os.lock.on', () => new Set());

/** Reset the idle countdown: a click, a key or the wheel in an HQ window, a spoken sentence. */
export function touchActivity() {
  state.lastActivity = Date.now();
}

/**
 * Current lock verdict, applying the idle timeout lazily. Lazy rather than on a
 * timer so it stays correct across a suspended laptop — a machine asleep for an
 * hour wakes up locked, where a setTimeout would have drifted or never fired.
 */
export function isLocked() {
  if (!lockActive()) return (state.told = false);
  const idleMs = Math.max(0, cfg().idle_minutes) * 60_000;
  if (!state.locked && idleMs > 0 && Date.now() - state.lastActivity > idleMs) {
    state.locked = true;
    state.unlockedBy = null;
    emit({ source: 'lock', kind: 'lock.locked', actor: 'system', payload: { reason: 'idle' } });
  }
  // Once for each time it locks, however that came about: the button, the idle
  // time, or the lock being switched on in Settings while HQ was up without it.
  const tell = state.locked && !state.told;
  state.told = state.locked;
  if (tell) for (const stop of onLock) stop();
  return state.locked;
}

export function lockNow(reason = 'manual') {
  const was = state.locked;
  state.locked = true;
  state.unlockedBy = null;
  if (!was) emit({ source: 'lock', kind: 'lock.locked', actor: 'user', payload: { reason } });
  isLocked(); // runs onLock
}

function unlockNow(method) {
  state.locked = state.told = false;
  state.unlockedBy = method;
  touchActivity();
  emit({ source: 'lock', kind: 'lock.unlocked', actor: 'user', payload: { method } });
}

export function lockStatus() {
  const c = cfg();
  const r = row();
  return {
    enabled: c.enabled,
    enrolled: Boolean(r),
    has_face: Boolean(r?.face_signature),
    active: lockActive(),
    locked: isLocked(),
    idle_minutes: c.idle_minutes,
    require_face: c.require_face,
    unlocked_by: state.unlockedBy,
  };
}

// ---- passphrase --------------------------------------------------------------

function hashPass(passphrase, saltHex) {
  return scryptSync(String(passphrase), Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN).toString('hex');
}

/** Constant-time compare; false (never throws) on any length/format mismatch. */
function sameHash(a, b) {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function verifyPassphrase(passphrase) {
  const r = row();
  if (!r || !passphrase) return false;
  const ok = sameHash(hashPass(passphrase, r.pass_salt), r.pass_hash);
  if (ok) unlockNow('passphrase');
  else emit({ source: 'lock', kind: 'lock.denied', actor: 'user', payload: { method: 'passphrase' } });
  return ok;
}

// ---- face signature ----------------------------------------------------------

const f32 = (buf) => new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);

/**
 * Scale-free distance between two signatures: the mean RELATIVE difference per
 * feature.
 *
 * Cosine similarity is the obvious choice and it is the wrong one here. Every
 * human face has broadly the same layout, so a landmark-geometry vector for a
 * stranger still sits at ~0.99 cosine against yours — the shared structure
 * swamps the individual variation that is the entire signal. Dividing each
 * feature's difference by its own magnitude throws that shared baseline away and
 * keeps only the part that differs between people.
 *
 * Returns 0 for identical, growing with dissimilarity (same person on the same
 * camera lands around 0.01-0.04; a different face is several times that).
 */
export function signatureDistance(a, b) {
  const n = Math.min(a.length, b.length);
  if (!n) return Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const denom = Math.abs(a[i]) + Math.abs(b[i]) + 1e-6;
    sum += Math.abs(a[i] - b[i]) / denom;
  }
  return sum / n;
}

/**
 * Turn the spread observed across enrollment frames into a match threshold.
 *
 * `spread` is the mean distance of each enrollment frame from their average —
 * i.e. how much this user's face wobbles frame to frame on this camera, under
 * this lighting, with these glasses. Allowing a generous multiple of that is
 * what makes the lock usable tomorrow morning rather than only in the exact
 * conditions of enrollment.
 *
 * The floor stops a preternaturally still user from enrolling a threshold so
 * tight that a normal expression fails; the ceiling stops a fidgety enrollment
 * from producing a threshold that would admit anyone.
 */
export function deriveTolerance(spread) {
  const t = (Number(spread) || 0) * 3.5;
  return Math.min(0.14, Math.max(0.035, t));
}

/**
 * Compare a live signature against the enrolled one.
 * Returns { ok, distance, tolerance } — the numbers come back even on failure
 * so Settings can show the user WHY a scan failed and let them retune, instead
 * of a bare "not recognized" they can do nothing with.
 */
export function verifyFace(signature) {
  const r = row();
  if (!r || !r.face_signature) return { ok: false, distance: null, tolerance: null, reason: 'no_face_enrolled' };
  const live = signature instanceof Float32Array ? signature : Float32Array.from(signature || []);
  const enrolled = f32(r.face_signature);
  if (live.length !== enrolled.length) {
    return { ok: false, distance: null, tolerance: null, reason: 'signature_shape_mismatch' };
  }
  const distance = signatureDistance(live, enrolled);
  const tolerance = Number(r.face_tolerance) || deriveTolerance(0);
  const ok = distance <= tolerance;
  if (ok) unlockNow('face');
  else emit({ source: 'lock', kind: 'lock.denied', actor: 'user', payload: { method: 'face' } });
  return { ok, distance, tolerance, reason: ok ? null : 'no_match' };
}

// ---- enrollment ---------------------------------------------------------------

/**
 * Enroll (or re-enroll). The passphrase is required every time — including on
 * re-enrollment, where it must match the EXISTING one, so that someone at an
 * unlocked screen cannot quietly swap in their own face.
 *
 * `frames` is an array of equal-length signatures. Their average becomes the
 * reference and their spread sets the tolerance, so one blink or one odd
 * expression cannot define the user's face.
 */
export function enroll({ frames, passphrase, currentPassphrase }) {
  if (!passphrase || String(passphrase).length < 6) {
    return { ok: false, error: 'A passphrase of at least 6 characters is required.' };
  }
  const existing = row();
  if (existing && !sameHash(hashPass(currentPassphrase ?? '', existing.pass_salt), existing.pass_hash)) {
    return { ok: false, error: 'Current passphrase is incorrect.' };
  }

  let sigBuf = null;
  let dim = null;
  let samples = 0;
  let tolerance = null;

  const list = (frames || [])
    .map((f) => (f instanceof Float32Array ? f : Float32Array.from(f || [])))
    .filter((f) => f.length > 0);

  if (list.length) {
    dim = list[0].length;
    if (list.some((f) => f.length !== dim)) {
      return { ok: false, error: 'Enrollment frames have inconsistent shapes.' };
    }
    if (list.length < 3) {
      return { ok: false, error: 'Need at least 3 good frames to enroll a face.' };
    }
    const avg = new Float32Array(dim);
    for (const f of list) for (let i = 0; i < dim; i++) avg[i] += f[i];
    for (let i = 0; i < dim; i++) avg[i] /= list.length;
    // Spread = how far a typical enrollment frame sits from that average.
    const spread = list.reduce((s, f) => s + signatureDistance(f, avg), 0) / list.length;
    tolerance = deriveTolerance(spread);
    sigBuf = Buffer.from(avg.buffer, avg.byteOffset, avg.byteLength);
    samples = list.length;
  }

  const salt = randomBytes(16).toString('hex');
  const hash = hashPass(passphrase, salt);

  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM os_lock WHERE id = 1').run();
    db.prepare(
      `INSERT INTO os_lock (id, face_signature, face_dim, face_samples, face_tolerance,
                            pass_hash, pass_salt, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    ).run(sigBuf, dim, samples, tolerance, hash, salt);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return { ok: false, error: `Could not save enrollment: ${e.message}` };
  }

  emit({
    source: 'lock', kind: 'lock.enrolled', actor: 'user',
    payload: { has_face: Boolean(sigBuf), samples, tolerance },
  });
  // Enrolling from an unlocked screen leaves it unlocked — being made to
  // re-authenticate against the thing you just set up is pure friction.
  unlockNow('enrollment');
  return { ok: true, has_face: Boolean(sigBuf), samples, tolerance };
}

/** Remove the enrollment entirely (and with it the lock). Passphrase-gated. */
export function clearEnrollment(passphrase) {
  const r = row();
  if (!r) return { ok: true };
  if (!sameHash(hashPass(passphrase ?? '', r.pass_salt), r.pass_hash)) {
    return { ok: false, error: 'Passphrase is incorrect.' };
  }
  db.prepare('DELETE FROM os_lock WHERE id = 1').run();
  state.locked = false;
  emit({ source: 'lock', kind: 'lock.cleared', actor: 'user' });
  return { ok: true };
}
