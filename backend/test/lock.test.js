// Lock screen: the state machine, the crypto, and above all the LOCKOUT
// INTERLOCKS. The face-matching maths lives here too, but the tests that matter
// most are the ones asserting you cannot end up locked out of your own app —
// those are the reason the passphrase is mandatory and the reason `enabled` is
// ignored without an enrollment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-lock-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

let db, lock, cfg;

before(async () => {
  ({ db } = await import('../os/db.js'));
  lock = await import('../os/lock.js');
  const { getOsConfig } = await import('../os/config.js');
  cfg = getOsConfig();
  cfg.vault.path = '';
});

after(() => {
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
});

const reset = () => { try { db.prepare('DELETE FROM os_lock').run(); } catch { /* no table yet */ } };

// A signature is a vector of distance ratios; these stand in for two faces.
const faceA = Float32Array.from({ length: 64 }, (_, i) => 1 + Math.sin(i) * 0.4);
const jitter = (v, amt, seed = 1) =>
  Float32Array.from(v, (x, i) => x + Math.sin(i * 12.9898 + seed) * amt);
const faceB = Float32Array.from({ length: 64 }, (_, i) => 1 + Math.cos(i * 1.7) * 0.4);

// --- signature maths ------------------------------------------------------------

test('signatureDistance is 0 for identical signatures and grows with difference', () => {
  assert.equal(lock.signatureDistance(faceA, faceA), 0);
  const near = lock.signatureDistance(faceA, jitter(faceA, 0.01));
  const far = lock.signatureDistance(faceA, faceB);
  assert.ok(near > 0, 'a jittered face is not identical');
  assert.ok(far > near * 3, `a different face should be much farther (near=${near}, far=${far})`);
});

test('signatureDistance is scale-free — a uniformly scaled face is still the same face', () => {
  // The browser already divides by inter-ocular distance, but the metric must
  // not reintroduce a magnitude dependence of its own.
  const scaled = Float32Array.from(faceA, (x) => x * 1.0);
  assert.equal(lock.signatureDistance(faceA, scaled), 0);
});

test('signatureDistance rejects mismatched/empty input instead of throwing', () => {
  assert.equal(lock.signatureDistance(new Float32Array(0), new Float32Array(0)), Infinity);
});

test('deriveTolerance clamps to a usable band', () => {
  // A preternaturally still enrollment must not produce an unmatchable threshold…
  assert.equal(lock.deriveTolerance(0), 0.035);
  // …and a fidgety one must not produce a threshold that admits anyone.
  assert.equal(lock.deriveTolerance(10), 0.14);
  // In between it tracks the observed spread.
  assert.ok(lock.deriveTolerance(0.02) > 0.035 && lock.deriveTolerance(0.02) < 0.14);
});

// --- enrollment interlocks -------------------------------------------------------

test('enrollment refuses a short or missing passphrase', () => {
  reset();
  assert.equal(lock.enroll({ passphrase: '' }).ok, false);
  assert.equal(lock.enroll({ passphrase: 'short' }).ok, false);
  assert.equal(lock.isEnrolled(), false, 'nothing was written');
});

test('a passphrase-only enrollment is allowed (no camera required)', () => {
  reset();
  const r = lock.enroll({ passphrase: 'correct horse' });
  assert.equal(r.ok, true);
  assert.equal(r.has_face, false);
  assert.equal(lock.isEnrolled(), true);
});

test('enrolling a face needs at least 3 consistent frames', () => {
  reset();
  assert.match(
    lock.enroll({ passphrase: 'correct horse', frames: [faceA, faceA] }).error,
    /at least 3/
  );
  reset();
  assert.match(
    lock.enroll({
      passphrase: 'correct horse',
      frames: [faceA, faceA, Float32Array.from([1, 2, 3])],
    }).error,
    /inconsistent shapes/
  );
});

test('re-enrollment requires the CURRENT passphrase (nobody swaps in their own face)', () => {
  reset();
  assert.equal(lock.enroll({ passphrase: 'correct horse' }).ok, true);
  const attempt = lock.enroll({ passphrase: 'new passphrase', currentPassphrase: 'wrong' });
  assert.equal(attempt.ok, false);
  assert.match(attempt.error, /Current passphrase/);
  // The original passphrase still works — the failed attempt changed nothing.
  assert.equal(lock.verifyPassphrase('correct horse'), true);
});

// --- unlocking --------------------------------------------------------------------

test('the passphrase unlocks, and a wrong one does not', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  lock.lockNow();
  assert.equal(lock.verifyPassphrase('nope'), false);
  assert.equal(lock.verifyPassphrase('correct horse'), true);
});

test('a face close to the enrolled one unlocks; a different face does not', () => {
  reset();
  // Enrol from frames that vary slightly, the way real captures do.
  const frames = [0, 1, 2, 3, 4].map((s) => jitter(faceA, 0.004, s));
  const r = lock.enroll({ passphrase: 'correct horse', frames });
  assert.equal(r.ok, true);
  assert.equal(r.has_face, true);

  lock.lockNow();
  const mine = lock.verifyFace(jitter(faceA, 0.004, 99));
  assert.equal(mine.ok, true, `own face should match (d=${mine.distance}, tol=${mine.tolerance})`);

  lock.lockNow();
  const other = lock.verifyFace(faceB);
  assert.equal(other.ok, false, `a different face must not match (d=${other.distance})`);
  // The numbers come back either way so Settings can explain a failed scan.
  assert.ok(other.distance > 0 && other.tolerance > 0);
});

test('a face check against a passphrase-only enrollment fails cleanly', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  const r = lock.verifyFace(faceA);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_face_enrolled');
});

test('a signature of the wrong length is refused, not silently compared', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse', frames: [faceA, faceA, faceA, faceA] });
  const r = lock.verifyFace(Float32Array.from([1, 2, 3]));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'signature_shape_mismatch');
});

// --- the lockout interlock ---------------------------------------------------------

test('enabled but NOT enrolled is treated as off — a config flag cannot lock you out', () => {
  reset();
  cfg.lock.enabled = true;
  assert.equal(lock.isEnrolled(), false);
  assert.equal(lock.lockActive(), false, 'no enrollment means no lock');
  assert.equal(lock.isLocked(), false, 'and therefore never locked');
  cfg.lock.enabled = false;
});

test('the lock only engages once BOTH enabled and enrolled', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  cfg.lock.enabled = false;
  assert.equal(lock.isLocked(), false, 'enrolled but switched off');
  cfg.lock.enabled = true;
  lock.lockNow();
  assert.equal(lock.isLocked(), true);
  lock.verifyPassphrase('correct horse');
  assert.equal(lock.isLocked(), false);
  cfg.lock.enabled = false;
});

test('idle re-lock fires on elapsed time, and activity postpones it', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  cfg.lock.enabled = true;
  cfg.lock.idle_minutes = 1;

  lock.verifyPassphrase('correct horse');
  assert.equal(lock.isLocked(), false);

  // Reach into time rather than sleeping a minute in the suite.
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 90_000; // 90s later, past a 1-minute idle
    assert.equal(lock.isLocked(), true, 'idle timeout re-locks');

    lock.verifyPassphrase('correct horse');
    lock.touchActivity();
    assert.equal(lock.isLocked(), false, 'activity resets the countdown');
  } finally {
    Date.now = realNow;
  }
  cfg.lock.enabled = false;
});

test('what may not go on behind the lock is stopped once each time HQ locks', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  cfg.lock.enabled = true;
  cfg.lock.idle_minutes = 1;
  let stopped = 0;
  const stop = () => { stopped += 1; };
  lock.onLock.add(stop);
  const realNow = Date.now;
  try {
    lock.lockNow(); lock.lockNow(); lock.isLocked();
    assert.equal(stopped, 1, 'the button, pressed twice');

    lock.verifyPassphrase('correct horse');
    Date.now = () => realNow() + 90_000;
    lock.isLocked(); lock.isLocked();
    assert.equal(stopped, 2, 'the idle time');

    // HQ came up without the lock, and it is switched on in Settings.
    cfg.lock.enabled = false;
    assert.equal(lock.isLocked(), false);
    cfg.lock.enabled = true;
    assert.equal(lock.isLocked(), true);
    assert.equal(stopped, 3, 'the switch');

    cfg.lock.enabled = false;
    lock.lockNow();
    assert.equal(stopped, 3, 'nothing locks, so nothing stops');
  } finally {
    Date.now = realNow;
    lock.onLock.delete(stop);
    cfg.lock.enabled = false;
  }
});

test('idle_minutes = 0 means launch-only locking (never re-locks on idle)', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  cfg.lock.enabled = true;
  cfg.lock.idle_minutes = 0;
  lock.verifyPassphrase('correct horse');

  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 86_400_000; // a day later
    assert.equal(lock.isLocked(), false);
  } finally {
    Date.now = realNow;
  }
  cfg.lock.enabled = false;
  cfg.lock.idle_minutes = 15;
});

test('clearing the enrollment is passphrase-gated and removes the lock', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse' });
  assert.equal(lock.clearEnrollment('wrong').ok, false, 'wrong passphrase cannot clear');
  assert.equal(lock.isEnrolled(), true);
  assert.equal(lock.clearEnrollment('correct horse').ok, true);
  assert.equal(lock.isEnrolled(), false);
});

test('status reports enough for the UI to explain itself', () => {
  reset();
  lock.enroll({ passphrase: 'correct horse', frames: [faceA, faceA, faceA] });
  const s = lock.lockStatus();
  assert.equal(s.enrolled, true);
  assert.equal(s.has_face, true);
  assert.equal(typeof s.idle_minutes, 'number');
  assert.equal(typeof s.locked, 'boolean');
});
