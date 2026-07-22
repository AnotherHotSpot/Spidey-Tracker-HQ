-- HQ/OS Phase 1 — the event bus substrate.
-- Append-only: enforced by triggers, not convention. The brain (Phase 5)
-- distills from this table; history must never be rewritten.

CREATE TABLE IF NOT EXISTS os_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now', 'localtime')),
  source       TEXT NOT NULL,             -- tasks|classes|events|budget|habits|people|quickadd|
                                          --   voice|agent|vault|brain|system
  kind         TEXT NOT NULL,             -- dotted verb: task.created, event.rescheduled,
                                          --   class.skipped, voice.transcript, agent.tool_called
  actor        TEXT NOT NULL DEFAULT 'user',  -- user | agent | scheduler | system
  session_id   TEXT,                      -- correlates agent/voice turns; NULL for organic use
  ref_type     TEXT,                      -- entity pointer: task|event|class|occurrence|
  ref_id       TEXT,                      --   transaction|note|person|goal|... (TEXT: vault paths fit)
  payload_json TEXT                       -- free-form JSON detail
);

CREATE INDEX IF NOT EXISTS idx_os_events_ts      ON os_events(ts);
CREATE INDEX IF NOT EXISTS idx_os_events_kind    ON os_events(kind, ts);
CREATE INDEX IF NOT EXISTS idx_os_events_source  ON os_events(source, ts);
CREATE INDEX IF NOT EXISTS idx_os_events_session ON os_events(session_id);

CREATE TRIGGER IF NOT EXISTS os_events_no_update BEFORE UPDATE ON os_events
BEGIN SELECT RAISE(ABORT, 'os_events is append-only'); END;

CREATE TRIGGER IF NOT EXISTS os_events_no_delete BEFORE DELETE ON os_events
BEGIN SELECT RAISE(ABORT, 'os_events is append-only'); END;
