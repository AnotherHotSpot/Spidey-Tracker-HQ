// SQLite via Node's built-in module — no native compilation required.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import { singleton } from './runtime.js';
import { weightFor } from './lib/scoring.js';
import { migrateLegacyResumes } from './lib/resume/migrate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = path.resolve(root, process.env.HQ_DB || 'data/hq.db');

// Ensure the data directory exists.
const dir = path.dirname(dbPath);
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

// ONE connection per process, shared across both module graphs — see
// backend/runtime.js. Without singleton() the Next-bundled copy of this module
// opens a second DatabaseSync on the same file and loads sqlite-vec twice.
//
// allowExtension: the HQ/OS vault index loads sqlite-vec (vector search).
// Loading stays disabled except for the one guarded call in backend/os/vault/.
export const db = singleton('db', () => {
  const conn = new DatabaseSync(dbPath, { allowExtension: true });
  conn.exec('PRAGMA journal_mode = WAL;');
  conn.exec('PRAGMA foreign_keys = ON;');
  return conn;
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS classes (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  location            TEXT,
  days                TEXT,            -- comma list of codes, e.g. 'Mon,Wed,Fri'
  start_time          TEXT,            -- 'HH:MM'
  end_time            TEXT,            -- 'HH:MM'
  term_start          TEXT,            -- 'YYYY-MM-DD'
  term_end            TEXT,            -- 'YYYY-MM-DD'
  professor_name      TEXT,
  professor_email     TEXT,
  syllabus_link       TEXT,
  notes               TEXT,
  -- attendance-email behaviour (Phase 4)
  email_mode          TEXT DEFAULT 'review',     -- 'review' | 'auto'
  grace_minutes       INTEGER DEFAULT 120,
  attendance_recipient TEXT DEFAULT 'professor', -- 'professor' | 'self' | 'custom'
  custom_email        TEXT,
  template_id         INTEGER,
  active              INTEGER DEFAULT 1,
  created_at          TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT NOT NULL,
  datetime_start TEXT NOT NULL,        -- 'YYYY-MM-DD HH:MM'
  datetime_end   TEXT,
  location       TEXT,
  category       TEXT DEFAULT 'personal', -- medical | academic | personal | work
  notes          TEXT,
  reminder_lead  INTEGER DEFAULT 30,   -- minutes before
  origin         TEXT DEFAULT 'local', -- 'local' | 'google'
  gcal_event_id  TEXT,
  gcal_calendar_id TEXT,
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS occurrences (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type       TEXT NOT NULL,     -- 'class' | 'event'
  source_id         INTEGER NOT NULL,
  date              TEXT NOT NULL,      -- 'YYYY-MM-DD'
  start_time        TEXT,
  end_time          TEXT,
  title             TEXT,
  location          TEXT,
  attendance_status TEXT DEFAULT 'upcoming', -- upcoming|pending|attended|missed|excused
  gcal_event_id     TEXT,
  notified          INTEGER DEFAULT 0,
  created_at        TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (source_type, source_id, date)
);

CREATE TABLE IF NOT EXISTS tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  due_date      TEXT,                  -- 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM'
  priority      TEXT DEFAULT 'med',    -- low | med | high
  class_id      INTEGER,
  status        TEXT DEFAULT 'open',   -- open | done
  notes         TEXT,
  reminder_lead INTEGER,
  completed_at  TEXT,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,            -- 'YYYY-MM-DD'
  amount     REAL NOT NULL,            -- always positive; sign implied by type
  type       TEXT NOT NULL,            -- 'income' | 'expense'
  category   TEXT DEFAULT 'Uncategorized',
  note       TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS budgets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  category     TEXT NOT NULL,
  month        TEXT NOT NULL,          -- 'YYYY-MM'
  limit_amount REAL NOT NULL,
  UNIQUE (category, month)
);

CREATE TABLE IF NOT EXISTS habits (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  active     INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS habit_logs (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id INTEGER NOT NULL,
  date     TEXT NOT NULL,
  done     INTEGER DEFAULT 1,
  UNIQUE (habit_id, date),
  FOREIGN KEY (habit_id) REFERENCES habits(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS internships (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  company    TEXT NOT NULL,
  role       TEXT NOT NULL,
  url        TEXT NOT NULL,            -- where to apply
  tier       TEXT NOT NULL,            -- company-quality tier: S | A | B
  fit        TEXT NOT NULL,            -- personal-fit tier: S | A | B | C
  pay        TEXT,                     -- display string ('$60–102/hr')
  window     TEXT,                     -- when applications open
  location   TEXT,
  applied    INTEGER DEFAULT 0,
  applied_at TEXT,
  sort_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_templates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  occurrence_id INTEGER,
  recipient     TEXT,
  subject       TEXT,
  body          TEXT,
  status        TEXT DEFAULT 'queued', -- queued | approved | sent | failed | cancelled
  mode          TEXT,                  -- review | auto
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  sent_at       TEXT,
  FOREIGN KEY (occurrence_id) REFERENCES occurrences(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT,                  -- reminder | attendance | budget | email | info
  title      TEXT NOT NULL,
  body       TEXT,
  ref_type   TEXT,
  ref_id     INTEGER,
  read       INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS people (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  nickname   TEXT,
  how_met    TEXT,
  location   TEXT,
  phone      TEXT,
  email      TEXT,
  tags       TEXT,               -- comma list
  notes      TEXT,               -- freeform profile notes
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS connections (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  person_a     INTEGER NOT NULL,  -- stored normalised: person_a < person_b
  person_b     INTEGER NOT NULL,
  relationship TEXT,              -- friend | family | coworker | partner | ...
  note         TEXT,
  created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (person_a, person_b),
  FOREIGN KEY (person_a) REFERENCES people(id) ON DELETE CASCADE,
  FOREIGN KEY (person_b) REFERENCES people(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS interactions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id  INTEGER NOT NULL,
  date       TEXT,               -- 'YYYY-MM-DD'
  kind       TEXT DEFAULT 'note', -- note | said | met | call | message
  body       TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS groups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT,
  color       TEXT,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS group_members (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id    INTEGER NOT NULL,
  person_id   INTEGER NOT NULL,
  group_role  TEXT,              -- their role/label within this group
  group_notes TEXT,              -- info specific to this group's context
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (group_id, person_id),
  FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
  FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
);

-- NOTE: map_items used to live here — the Leaflet /map tab's pins and street
-- lines. That tab was retired in v0.127.0 (it never held a single row) and
-- personal geography moved to the Spidey Map contacts layer, which pins people
-- directly via people.lat/lng. Fresh databases no longer create the table; the
-- migration below drops it from existing ones when it is empty.

-- Productivity tracking (auto-logged; activity_events is the source of truth,
-- snapshots are disposable rollups).
CREATE TABLE IF NOT EXISTS projects (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  description  TEXT,
  status       TEXT DEFAULT 'active',   -- active | paused | shipped | abandoned
  started_at   TEXT,
  completed_at TEXT,
  tags         TEXT,                    -- JSON list
  created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at   TEXT
);

CREATE TABLE IF NOT EXISTS goals (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  description   TEXT,
  cadence       TEXT DEFAULT 'weekly',    -- weekly | monthly | yearly
  metric_type   TEXT DEFAULT 'count',     -- count | minutes | currency | percent
  target_value  REAL DEFAULT 1,
  source_filter TEXT,                     -- JSON {sources:[], event_types:[], entity_ids:[]}
  project_id    INTEGER,
  habit_id      INTEGER,                  -- optional: the habit whose check-ins feed this goal
  period_start  TEXT,
  period_end    TEXT,
  status        TEXT DEFAULT 'active',    -- active | met | missed | archived
  category      TEXT,                     -- life-area tag: Health, Career, Learning…
  recurring     INTEGER DEFAULT 0,        -- 1 = auto re-arm into the next period on close
  milestone_pct INTEGER DEFAULT 0,        -- highest %-milestone already announced (resets on roll)
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
);

-- Closed-period ledger for recurring goals. One row per period that has ended,
-- recording whether the target was met. This is the source of truth for streaks
-- and the per-goal history timeline: the live goals row only ever holds the
-- CURRENT window, so without this the past would be unrecoverable after a roll.
CREATE TABLE IF NOT EXISTS goal_periods (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id       INTEGER NOT NULL,
  period_start  TEXT NOT NULL,
  period_end    TEXT NOT NULL,
  target_value  REAL,
  final_value   REAL,
  met           INTEGER DEFAULT 0,
  closed_at     TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE,
  UNIQUE (goal_id, period_start)
);

CREATE TABLE IF NOT EXISTS activity_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at      TEXT NOT NULL,       -- 'YYYY-MM-DD HH:MM:SS' local (repo convention)
  source           TEXT NOT NULL,       -- tasks|classes|events|budget|medical|projects|habits|manual
  event_type       TEXT NOT NULL,       -- e.g. task.completed, class.attended
  entity_id        INTEGER,
  project_id       INTEGER,
  goal_id          INTEGER,
  weight           REAL DEFAULT 1.0,
  duration_minutes INTEGER,
  metadata_json    TEXT,
  dedupe_key       TEXT UNIQUE,         -- idempotency; NULL = repeatable event
  created_at       TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
  FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS productivity_snapshots (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  period_type    TEXT NOT NULL,          -- week | month | year
  period_start   TEXT NOT NULL,          -- 'YYYY-MM-DD'
  period_end     TEXT NOT NULL,
  score          REAL DEFAULT 0,
  event_count    INTEGER DEFAULT 0,
  active_minutes INTEGER DEFAULT 0,
  by_source_json TEXT,
  goals_met      INTEGER DEFAULT 0,
  goals_total    INTEGER DEFAULT 0,
  computed_at    TEXT,
  UNIQUE (period_type, period_start)
);

-- Résumé editor. Multiple versions: a master plus job-tailored variants you
-- duplicate and tweak. The version's own name is "label" (NOT "name") on
-- purpose — the Content Protocol's mask rewrites "name" fields as fake people,
-- which would scramble the version picker; "label" passes through untouched
-- while the real PII (full_name/email/phone/location) still gets masked.
CREATE TABLE IF NOT EXISTS resumes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  label      TEXT NOT NULL,           -- "Master", "SWE — Acme"
  is_master  INTEGER DEFAULT 0,
  full_name  TEXT,
  headline   TEXT,                    -- "CS student · security research"
  email      TEXT,
  phone      TEXT,
  location   TEXT,
  links      TEXT,                    -- JSON [{label,url}]
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT
);

-- NOTE: resume_sections and resume_entries used to live here. The document now
-- lives whole in resumes.data as a Reactive-Resume-v5 JSON document (see
-- lib/resume/schema.js), so fresh databases no longer create those tables.
-- Existing databases still have them — backend/lib/resume/migrate.js reads them
-- once to build data, then nothing touches them again. They are dropped in a
-- later release; until then anything that references them must tolerate their
-- absence (see backend/reset.js).

CREATE INDEX IF NOT EXISTS idx_ae_occurred ON activity_events(occurred_at);
CREATE INDEX IF NOT EXISTS idx_ae_source   ON activity_events(source, occurred_at);
CREATE INDEX IF NOT EXISTS idx_ae_project  ON activity_events(project_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_ae_goal     ON activity_events(goal_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_gp_goal     ON goal_periods(goal_id, period_start);

CREATE INDEX IF NOT EXISTS idx_conn_a      ON connections(person_a);
CREATE INDEX IF NOT EXISTS idx_conn_b      ON connections(person_b);
CREATE INDEX IF NOT EXISTS idx_inter_person ON interactions(person_id);
CREATE INDEX IF NOT EXISTS idx_gm_group    ON group_members(group_id);
CREATE INDEX IF NOT EXISTS idx_gm_person   ON group_members(person_id);
CREATE INDEX IF NOT EXISTS idx_occ_date   ON occurrences(date);
CREATE INDEX IF NOT EXISTS idx_occ_status ON occurrences(attendance_status);
CREATE INDEX IF NOT EXISTS idx_tx_date    ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tasks_due  ON tasks(due_date);
`;

// Idempotent column migrations for DBs created by earlier phases.
function ensureColumn(table, col, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}

// Default settings on first run.
const DEFAULT_SETTINGS = {
  schema_version: '1',
  user_name: process.env.HQ_USER_NAME || 'there',
  attendance_default_mode: 'review',
  attendance_default_grace: '120',
  weather_location: '', // city name for the Today header; blank = use browser geolocation only
  weather_unit: 'f',    // 'f' | 'c'
};

// Schema + column migrations + seed settings, exactly once per process. Every
// statement here is already idempotent (IF NOT EXISTS / INSERT OR IGNORE), so
// the singleton is about not redoing the work in Next's copy of this module
// rather than about correctness — but it keeps boot cheap and the intent plain.
singleton('db.schema', () => {
  db.exec(SCHEMA);

  ensureColumn('events', 'reminder_fired', 'INTEGER DEFAULT 0');
  ensureColumn('tasks', 'reminder_fired', 'INTEGER DEFAULT 0');
  ensureColumn('events', 'gcal_synced_at', 'TEXT');
  ensureColumn('email_log', 'scheduled_at', 'TEXT');
  ensureColumn('people', 'traits', 'TEXT');
  ensureColumn('people', 'birthday', 'TEXT');
  ensureColumn('people', 'pos_x', 'REAL');
  ensureColumn('people', 'pos_y', 'REAL');
  // v0.127.0 — contacts moved onto the Spidey Map, so a person now carries a
  // real-world pin instead of only a free-text `location`. Both NULL = "no pin
  // placed yet"; the contact still lists, it just isn't on the map.
  ensureColumn('people', 'lat', 'REAL');
  ensureColumn('people', 'lng', 'REAL');
  ensureColumn('tasks', 'repeat', "TEXT DEFAULT 'none'"); // none | daily | weekly | monthly
  // Which completed task auto-created this one. Undoing a completion has to be
  // able to find (and remove) the follow-up it spawned, or reopening leaves two
  // open copies of the same chore behind.
  ensureColumn('tasks', 'spawned_from', 'INTEGER');
  ensureColumn('goals', 'category', 'TEXT'); // life-area tag
  ensureColumn('goals', 'recurring', 'INTEGER DEFAULT 0'); // auto re-arm each period
  ensureColumn('goals', 'milestone_pct', 'INTEGER DEFAULT 0'); // highest milestone announced
  // v0.127.0 — a goal can be fed by ONE habit: checking the habit logs a
  // habit.checked event that goalProgress counts through source_filter's
  // entity_ids. This is what stopped "study daily" (habit) and "20 study
  // sessions" (goal) from being two dead trackers of the same intention.
  ensureColumn('goals', 'habit_id', 'INTEGER');

  // v0.127.0 — the Leaflet /map tab is gone; contacts live on the Spidey Map.
  // Guarded on emptiness: an unused table is dropped, but a database that
  // actually holds pins keeps them rather than having them destroyed by an
  // upgrade. Nothing reads map_items after this release either way.
  if (db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='map_items'").get().n) {
    if (!db.prepare('SELECT COUNT(*) n FROM map_items').get().n) db.exec('DROP TABLE map_items');
  }
  ensureColumn('resumes', 'style', 'TEXT'); // legacy look {template,font,accent,size,density} — read once by the migration
  ensureColumn('resumes', 'data', 'TEXT');          // the résumé itself: a v5 ResumeData JSON document
  ensureColumn('resumes', 'legacy_json', 'TEXT');   // pre-migration snapshot — the rollback artifact
  ensureColumn('resumes', 'schema_version', 'INTEGER DEFAULT 0');

  // Convert any résumé still on the old relational schema into a `data`
  // document. Idempotent, and a no-op once every row has one.
  const resumeMigration = migrateLegacyResumes(db);
  if (resumeMigration.migrated) {
    console.log(`[db] migrated ${resumeMigration.migrated} résumé(s) to the v5 document schema`);
  }

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);

  // One-time: when the productivity scoring model changes, re-derive every stored
  // activity weight from the current impact ladder and drop the snapshot cache so
  // rollups rebuild from the new weights on demand. Gated by a version marker so
  // it runs exactly once per model bump. (Inline here — not via productivity.js —
  // to avoid a db ⇄ productivity import cycle. weightFor is pure.)
  const SCORING_MODEL_VERSION = '2';
  if (getSetting('scoring_model_version') !== SCORING_MODEL_VERSION) {
    const rows = db.prepare('SELECT id, event_type, metadata_json, weight FROM activity_events').all();
    const upd = db.prepare('UPDATE activity_events SET weight = ? WHERE id = ?');
    db.exec('BEGIN');
    try {
      for (const r of rows) {
        let meta = {};
        try { meta = JSON.parse(r.metadata_json) || {}; } catch { /* no metadata */ }
        const w = weightFor(r.event_type, meta);
        if (w !== r.weight) upd.run(w, r.id);
      }
      db.prepare('DELETE FROM productivity_snapshots').run();
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    setSetting('scoring_model_version', SCORING_MODEL_VERSION);
  }
  return true;
});

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

export { dbPath };
