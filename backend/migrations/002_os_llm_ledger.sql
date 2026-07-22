-- HQ/OS Phase 2 — usage & cost ledger.
-- One row per agent run through backend/os/llm/client.js (the only code path
-- that can talk to Claude). Under subscription billing the cost is the
-- MODELED api-equivalent cost, still useful for caps and trends.

CREATE TABLE IF NOT EXISTS os_llm_calls (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now', 'localtime')),
  session_id            TEXT,
  model                 TEXT NOT NULL,
  purpose               TEXT NOT NULL DEFAULT 'chat',   -- chat | distill | embed | classify
  input_tokens          INTEGER DEFAULT 0,
  output_tokens         INTEGER DEFAULT 0,
  cache_creation_tokens INTEGER DEFAULT 0,
  cache_read_tokens     INTEGER DEFAULT 0,
  stop_reason           TEXT,
  latency_ms            INTEGER,
  num_turns             INTEGER,
  tool_calls_json       TEXT,
  estimated_cost_usd    REAL DEFAULT 0,
  billing               TEXT DEFAULT 'subscription',    -- subscription | api
  error                 TEXT
);

CREATE INDEX IF NOT EXISTS idx_os_llm_ts      ON os_llm_calls(ts);
CREATE INDEX IF NOT EXISTS idx_os_llm_session ON os_llm_calls(session_id);
CREATE INDEX IF NOT EXISTS idx_os_llm_purpose ON os_llm_calls(purpose, ts);

-- Org-side numbers from the Anthropic Admin API (only populated when
-- ANTHROPIC_ADMIN_KEY is set; the nightly job is skipped otherwise).
CREATE TABLE IF NOT EXISTS os_usage_reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')),
  report_date  TEXT NOT NULL,        -- YYYY-MM-DD the report covers
  kind         TEXT NOT NULL,        -- usage | cost
  payload_json TEXT NOT NULL,
  UNIQUE (report_date, kind)
);
