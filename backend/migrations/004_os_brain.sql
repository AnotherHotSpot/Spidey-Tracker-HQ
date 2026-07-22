-- HQ/OS Phase 5 — the self-updating brain (structured source of truth).
-- The vault notes HQ/Brain/{Facts,Patterns,Retired}.md are RENDERED from these
-- tables (like the daily brief); the DB owns confidence/evidence/support math.
--
-- Three tiers: episodic = os_events (already append-only); semantic =
-- os_brain_facts; procedural = os_brain_rules. Every belief traces to event ids.

CREATE TABLE IF NOT EXISTS os_brain_facts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  text          TEXT NOT NULL,
  category      TEXT NOT NULL,           -- schedule|preference|behavior|project|routine|study-habit|finance-habit
  confidence    REAL NOT NULL DEFAULT 0.6,
  evidence_json TEXT NOT NULL,           -- JSON array of os_events ids
  rationale     TEXT,
  status        TEXT NOT NULL DEFAULT 'active', -- active | retired | suppressed
  embedding     TEXT,                    -- JSON float[384], for feed-forward retrieval
  created_at    TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime')),
  updated_at    TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime')),
  retired_at    TEXT
);

CREATE TABLE IF NOT EXISTS os_brain_rules (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  text          TEXT NOT NULL,           -- a falsifiable pattern about the user's behavior
  category      TEXT NOT NULL,
  confidence    REAL NOT NULL DEFAULT 0.6,
  support       INTEGER NOT NULL DEFAULT 0,       -- times behavior confirmed it
  contradiction INTEGER NOT NULL DEFAULT 0,       -- times behavior falsified it
  evidence_json TEXT NOT NULL,
  rationale     TEXT,
  status        TEXT NOT NULL DEFAULT 'active',   -- active | retired | suppressed
  embedding     TEXT,
  created_at    TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime')),
  updated_at    TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime')),
  retired_at    TEXT
);

-- The review queue: proposed diffs below the confidence threshold, awaiting
-- the user's approve/edit/reject. High-confidence diffs skip this (auto-applied).
CREATE TABLE IF NOT EXISTS os_brain_diffs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id        INTEGER,
  op            TEXT NOT NULL,           -- add_fact|revise_fact|retire_fact|add_pattern|strengthen_pattern|weaken_pattern
  tier          TEXT NOT NULL,           -- fact | pattern
  target_id     INTEGER,                 -- for revise/retire/strengthen/weaken
  text          TEXT,
  category      TEXT,
  confidence    REAL,
  evidence_json TEXT,
  rationale     TEXT,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending|approved|rejected|auto_applied
  created_at    TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime')),
  resolved_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_brain_diffs_status ON os_brain_diffs(status);

-- Diffs the validator dropped (drift guard). The user checks this.
CREATE TABLE IF NOT EXISTS os_brain_violations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     INTEGER,
  op         TEXT,
  text       TEXT,
  category   TEXT,
  reason     TEXT NOT NULL,
  raw_json   TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime'))
);

-- Suppression memory: text the user repeatedly rejects stops being re-proposed.
CREATE TABLE IF NOT EXISTS os_brain_suppressions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  norm_text   TEXT UNIQUE NOT NULL,     -- normalized proposal text
  rejections  INTEGER NOT NULL DEFAULT 1,
  suppressed  INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime'))
);

CREATE TABLE IF NOT EXISTS os_brain_runs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at     TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S','now','localtime')),
  finished_at    TEXT,
  events_from_id INTEGER,               -- exclusive lower bound of os_events consumed
  events_to_id   INTEGER,               -- inclusive upper bound
  event_count    INTEGER DEFAULT 0,
  proposed       INTEGER DEFAULT 0,
  applied        INTEGER DEFAULT 0,
  queued         INTEGER DEFAULT 0,
  violations     INTEGER DEFAULT 0,
  trigger        TEXT DEFAULT 'manual',  -- manual | nightly | review
  error          TEXT
);
