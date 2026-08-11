-- HQ lock screen: one enrolled face signature + one passphrase.
--
-- Single-row by construction (id is pinned to 1) — HQ is single-user by design,
-- and a second row would only ever mean "someone else can open this".
--
-- pass_hash / pass_salt are NOT NULL on purpose. That is the lockout interlock:
-- the schema makes it impossible to enroll a face without also setting a
-- passphrase, so a camera that stops working, a haircut, or bad lighting can
-- never leave the user shut out of their own data. Enrollment writes both or
-- neither.
--
-- face_signature is a Float32Array of normalized inter-landmark distance ratios
-- (see components/os/faceSignature.js), NOT an image and NOT raw landmarks —
-- there is no face here to recover. It is averaged over face_samples frames so
-- one blink or one odd expression at enrollment does not define the reference.
-- face_tolerance is the match threshold, CALIBRATED AT ENROLLMENT rather than
-- hardcoded. A fixed similarity cutoff is guesswork: it has to hold across
-- different faces, cameras, and lighting, and a number that works on one setup
-- false-rejects on another. Instead enrollment measures how far the user's own
-- frames sit from their average (their natural frame-to-frame spread) and
-- derives the threshold from that — see deriveTolerance() in backend/os/lock.js.
CREATE TABLE IF NOT EXISTS os_lock (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  face_signature BLOB,
  face_dim       INTEGER,
  face_samples   INTEGER,
  face_tolerance REAL,
  pass_hash      TEXT NOT NULL,
  pass_salt      TEXT NOT NULL,
  enrolled_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at     TEXT DEFAULT CURRENT_TIMESTAMP
);
