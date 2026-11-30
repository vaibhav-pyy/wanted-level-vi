-- WANTED LEVEL 6 — database schema (SQLite)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','judge')),
  display_name  TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  tag         TEXT NOT NULL DEFAULT '',          -- short crew tag shown on HUD
  color       TEXT NOT NULL DEFAULT '#ff3ea5',
  members     TEXT NOT NULL DEFAULT '[]',        -- JSON [{name, usn, phone}]
  login_code  TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disqualified')),
  in_round1   INTEGER NOT NULL DEFAULT 1,
  in_round2   INTEGER NOT NULL DEFAULT 1,
  qualified   INTEGER NOT NULL DEFAULT 0,        -- confirmed for Project Blackbox
  pass_id     TEXT,                              -- registration-form Pass ID (CSV import key); NULL for manual crews
  registered_at TEXT,                            -- timestamp from the registration form
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Round 1 (Cops vs Robbers) pairings
CREATE TABLE IF NOT EXISTS matches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  game            TEXT NOT NULL,
  cop_team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  robber_team_id  INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done')),
  winner          TEXT CHECK (winner IN ('cops','robbers','draw')),
  cop_points      REAL NOT NULL DEFAULT 0,
  robber_points   REAL NOT NULL DEFAULT 0,
  slot            INTEGER,                        -- R1 slot from the draw (NULL = added by hand)
  draw_no         INTEGER,                        -- which slot draw created it (the latest one is the live schedule)
  card            INTEGER,                        -- R1 game card of the pair (1..games): the order it plays every mini-game in
  seq             INTEGER,                        -- position of this game on the card (1 = first game)
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Every point awarded in Round 1 or Round 2 is an entry (auditable, editable)
CREATE TABLE IF NOT EXISTS score_entries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  round       INTEGER NOT NULL CHECK (round IN (1,2)),
  points      REAL NOT NULL,
  label       TEXT NOT NULL DEFAULT '',
  criteria    TEXT,                               -- JSON {creativity: 8, ...} (Round 2)
  feedback    TEXT NOT NULL DEFAULT '',
  judge       TEXT NOT NULL DEFAULT '',
  match_id    INTEGER REFERENCES matches(id) ON DELETE CASCADE,
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_scores_team ON score_entries(team_id, round);

-- Round 2 model submissions (one current submission per crew; resubmitting replaces it)
CREATE TABLE IF NOT EXISTS r2_submissions (
  team_id          INTEGER PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  title            TEXT NOT NULL DEFAULT '',       -- NPC name / concept
  description      TEXT NOT NULL DEFAULT '',
  tools            TEXT NOT NULL DEFAULT '',       -- tools the crew says they used
  link             TEXT NOT NULL DEFAULT '',       -- Sketchfab / Drive / GitHub / HF link
  file_name        TEXT,                           -- original upload name (shown)
  file_stored      TEXT,                           -- stored name under DATA_DIR/uploads/r2/team-<id>/ (server only)
  file_size        INTEGER,
  file_type        TEXT,
  file_uploaded_at TEXT,
  origin           TEXT NOT NULL DEFAULT '',       -- character origin (description = backstory)
  video_name       TEXT,                           -- TRELLIS turntable video (file_* = character image)
  video_stored     TEXT,
  video_size       INTEGER,
  video_type       TEXT,
  video_uploaded_at TEXT,
  submitted_at     TEXT,                           -- set when the crew locks it in for AI judging
  version          INTEGER NOT NULL DEFAULT 1,     -- bumps each time the crew presses Save
  reviewed         INTEGER NOT NULL DEFAULT 0,
  review_note      TEXT NOT NULL DEFAULT '',       -- HQ only
  reviewed_by      TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Project Blackbox -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS checkpoints (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  code_name         TEXT NOT NULL UNIQUE,         -- e.g. "A" / "Safehouse"
  name              TEXT NOT NULL,                -- internal location name (admin only)
  location_reveal   TEXT NOT NULL,                -- what the team sees once unlocked
  teaser            TEXT NOT NULL DEFAULT '',     -- vague flavour the character may drop
  unlock_conditions TEXT NOT NULL DEFAULT '',     -- what must happen before the NPC gives it up
  task              TEXT NOT NULL DEFAULT '',     -- the NPC's price: a task the crew must complete in chat (e.g. tell a story)
  trigger_keywords  TEXT NOT NULL DEFAULT '',     -- comma list (mock engine)
  min_attempts      INTEGER NOT NULL DEFAULT 2,   -- server-enforced minimum messages before reveal
  pity_attempts     INTEGER NOT NULL DEFAULT 0,   -- auto-reveal after N messages (0 = never)
  default_code      TEXT NOT NULL,                -- fallback cheat code
  sort              INTEGER NOT NULL DEFAULT 0,
  qr_token          TEXT                          -- secret in the QR code posted at this place (QR check-in mode)
);

-- Team-scoped cheat codes (one envelope per team at each checkpoint)
CREATE TABLE IF NOT EXISTS team_codes (
  team_id        INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  checkpoint_id  INTEGER NOT NULL REFERENCES checkpoints(id) ON DELETE CASCADE,
  code           TEXT NOT NULL,
  PRIMARY KEY (team_id, checkpoint_id)
);

CREATE TABLE IF NOT EXISTS characters (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  avatar       TEXT NOT NULL DEFAULT '🕶️',
  color        TEXT NOT NULL DEFAULT '#ff3ea5',
  personality  TEXT NOT NULL,
  speech_style TEXT NOT NULL DEFAULT '',
  greeting     TEXT NOT NULL DEFAULT '',
  resistance   INTEGER NOT NULL DEFAULT 3 CHECK (resistance BETWEEN 1 AND 5)
);

CREATE TABLE IF NOT EXISTS final_teams (
  team_id          INTEGER PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  slot             INTEGER NOT NULL,
  sequence         TEXT NOT NULL DEFAULT '[]',   -- JSON [checkpoint_id ...]
  character_id     INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','active','finished')),
  current_step     INTEGER NOT NULL DEFAULT 0,   -- 0..N-1 checkpoints, N = return to base
  step_phase       TEXT NOT NULL DEFAULT 'locked' CHECK (step_phase IN ('locked','revealed')),
  step_attempts    INTEGER NOT NULL DEFAULT 0,   -- chat messages sent on current step
  wrong_streak     INTEGER NOT NULL DEFAULT 0,
  lockout_until    TEXT,
  finish_code      TEXT NOT NULL DEFAULT '',
  started_at       TEXT,
  finished_at      TEXT,
  finish_rank      INTEGER
);

CREATE TABLE IF NOT EXISTS step_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id        INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  step           INTEGER NOT NULL,
  checkpoint_id  INTEGER REFERENCES checkpoints(id) ON DELETE SET NULL,
  revealed_at    TEXT,
  revealed_by    TEXT,                            -- llm | mock | pity | admin | auto
  cleared_at     TEXT,
  messages_used  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (team_id, step)
);

CREATE TABLE IF NOT EXISTS submissions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id        INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  step           INTEGER NOT NULL,
  checkpoint_id  INTEGER,
  code_entered   TEXT NOT NULL,
  result         TEXT NOT NULL,                   -- correct | wrong | foreign | locked | not_revealed
  note           TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id     INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  step        INTEGER NOT NULL DEFAULT 0,
  role        TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content     TEXT NOT NULL,
  meta        TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_team ON chat_messages(team_id, id);

CREATE TABLE IF NOT EXISTS activity (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT NOT NULL,
  team_id     INTEGER,
  message     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- Crew feedback: 1-5 stars + optional comment per round ('round1','round2','round3','event'), one per crew per round
CREATE TABLE IF NOT EXISTS feedback (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  round       TEXT NOT NULL,
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (team_id, round)
);
