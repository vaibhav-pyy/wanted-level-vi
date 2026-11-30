'use strict';
// Thin wrapper over Node's built-in SQLite (node:sqlite) — no native modules to compile.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

let db;

function open(file = config.DB_FILE) {
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  migrate();
  return db;
}

/** Small additive migrations for data files created by older versions of the schema. */
function migrate() {
  const cols = new Set(db.prepare('PRAGMA table_info(teams)').all().map((c) => c.name));
  if (!cols.has('pass_id')) db.exec('ALTER TABLE teams ADD COLUMN pass_id TEXT');
  if (!cols.has('registered_at')) db.exec('ALTER TABLE teams ADD COLUMN registered_at TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_pass_id ON teams(pass_id COLLATE NOCASE) WHERE pass_id IS NOT NULL');
  const cpCols = new Set(db.prepare('PRAGMA table_info(checkpoints)').all().map((c) => c.name));
  if (!cpCols.has('qr_token')) db.exec('ALTER TABLE checkpoints ADD COLUMN qr_token TEXT');
  if (!cpCols.has('task')) db.exec("ALTER TABLE checkpoints ADD COLUMN task TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_checkpoints_qr ON checkpoints(qr_token) WHERE qr_token IS NOT NULL');
  fillQrTokens();
  const subCols = new Set(db.prepare('PRAGMA table_info(r2_submissions)').all().map((c) => c.name));
  for (const [c, t] of [['origin', "TEXT NOT NULL DEFAULT ''"], ['video_name', 'TEXT'], ['video_stored', 'TEXT'], ['video_size', 'INTEGER'],
    ['video_type', 'TEXT'], ['video_uploaded_at', 'TEXT'], ['submitted_at', 'TEXT']]) if (!subCols.has(c)) db.exec(`ALTER TABLE r2_submissions ADD COLUMN ${c} ${t}`);
  const mCols = new Set(db.prepare('PRAGMA table_info(matches)').all().map((c) => c.name));
  if (!mCols.has('slot')) db.exec('ALTER TABLE matches ADD COLUMN slot INTEGER');
  if (!mCols.has('draw_no')) db.exec('ALTER TABLE matches ADD COLUMN draw_no INTEGER');
  if (!mCols.has('card')) db.exec('ALTER TABLE matches ADD COLUMN card INTEGER');
  if (!mCols.has('seq')) db.exec('ALTER TABLE matches ADD COLUMN seq INTEGER');
  db.exec('UPDATE matches SET draw_no = 1 WHERE slot IS NOT NULL AND draw_no IS NULL');
  migrateR2Ai();
  migrateVenue();
  migrateRomanVI();
  migrateCardsAndTasks();
}

/**
 * One-time (event day): Round 1 switches to game cards (each pair plays every mini-game, 5 pairs per slot, 4 slots),
 * Round 2 lists more open-source image-to-3D tools, and the final-round NPCs ask for a task (a story, a verse…)
 * instead of handing the envelope over on the first friendly message.
 */
function migrateCardsAndTasks() {
  const done = getSetting('migrations', {});
  if (done.cardsTasks) return;
  const { DEFAULTS } = require('../services/settings');
  const r1 = getSetting('round1', null);
  if (r1) setSetting('round1', { ...r1, slotCount: DEFAULTS.round1.slotCount, pairsPerSlot: DEFAULTS.round1.pairsPerSlot });
  const r2 = getSetting('round2', null);
  if (r2) {
    const names = new Set((r2.tools || []).map((t) => String(t.name).toLowerCase()));
    const brief = r2.brief === LEGACY_R2_BRIEF ? DEFAULTS.round2.brief : r2.brief;
    setSetting('round2', { ...r2, brief, tools: [...(r2.tools || []), ...DEFAULTS.round2.tools.filter((t) => !names.has(t.name.toLowerCase()))] });
  }
  const { CHECKPOINTS } = require('./seed');
  for (const c of CHECKPOINTS) {
    db.prepare(`UPDATE checkpoints SET task = ?, unlock_conditions = ?, min_attempts = ?, pity_attempts = ?, trigger_keywords = ?
                WHERE code_name = ? AND task = ''`).run(c.task, c.unlock_conditions, c.min_attempts, c.pity_attempts, c.trigger_keywords, c.code_name);
  }
  db.exec('UPDATE characters SET resistance = 3 WHERE resistance < 3');
  setSetting('migrations', { ...done, cardsTasks: true });
}
const LEGACY_R2_BRIEF = 'Create an original GTA-style character for the theme. Generate a picture of it with ChatGPT, Gemini or any AI image generator, turn that picture into a 3D model with TRELLIS, then upload the picture, the 3D model video and a creative backstory and origin. An AI judge scores every crew on looks and backstory.';

/** One-time: the event is branded WANTED LEVEL VI (Roman numeral) on screen. Internal ids (WL6-…, wl6_session) stay. */
function migrateRomanVI() {
  const done = getSetting('migrations', {});
  if (done.romanVI) return;
  const ev = getSetting('event', null);
  if (ev && /WANTED LEVEL 6/i.test(ev.name || '')) setSetting('event', { ...ev, name: ev.name.replace(/WANTED LEVEL 6/gi, 'WANTED LEVEL VI') });
  db.exec("UPDATE checkpoints SET location_reveal = REPLACE(location_reveal, 'WANTED LEVEL 6', 'WANTED LEVEL VI')");
  setSetting('migrations', { ...done, romanVI: true });
}

/** One-time: the event moved (main venue: Indoor Basketball Court; Project Blackbox start/return: Incubation Center). */
function migrateVenue() {
  const done = getSetting('migrations', {});
  if (done.venue2) return;
  const ev = getSetting('event', null);
  if (ev) {
    const next = { ...ev };
    if (!ev.venue || ev.venue === 'Ideal Lab') next.venue = 'Indoor Basketball Court';
    if (!ev.startPoint || /^Ideal Lab/.test(ev.startPoint)) next.startPoint = 'Incubation Center';
    setSetting('event', next);
  }
  setSetting('migrations', { ...done, venue2: true });
}

/** One-time settings move to the AI-judged Round 2: TRELLIS-only toolkit, looks + backstory criteria. */
function migrateR2Ai() {
  const done = getSetting('migrations', {});
  if (done.r2ai) return;
  const { DEFAULTS } = require('../services/settings');
  const r2 = getSetting('round2', null);
  if (r2) setSetting('round2', { ...r2, tools: DEFAULTS.round2.tools, brief: DEFAULTS.round2.brief });
  const sc = getSetting('scoring', null);
  const OLD = 'creativity,relevance,execution,presentation';
  if (sc && (sc.r2Criteria || []).map((c) => c.key).join() === OLD) setSetting('scoring', { ...sc, r2Criteria: DEFAULTS.scoring.r2Criteria });
  setSetting('migrations', { ...done, r2ai: true });
}

// QR tokens: 8 chars without look-alikes (0/O, 1/I/L), so the code printed under a QR can also be typed.
const QR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function qrToken() { const b = require('node:crypto').randomBytes(8); return [...b].map((x) => QR_ALPHABET[x % QR_ALPHABET.length]).join(''); }
/** Gives every checkpoint without one a fresh QR token. Safe to call any time. */
function fillQrTokens() {
  for (const r of conn().prepare('SELECT id FROM checkpoints WHERE qr_token IS NULL').all()) conn().prepare('UPDATE checkpoints SET qr_token = ? WHERE id = ?').run(qrToken(), r.id);
}

const plain = (row) => (row ? { ...row } : row);

function conn() {
  if (!db) open();
  return db;
}

const get = (sql, ...p) => plain(conn().prepare(sql).get(...p));
const all = (sql, ...p) => conn().prepare(sql).all(...p).map(plain);
const run = (sql, ...p) => conn().prepare(sql).run(...p);

let depth = 0;
/** Run fn inside a transaction (re-entrant: nested calls join the outer transaction). */
function tx(fn) {
  if (depth > 0) return fn();
  conn().exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    conn().exec('COMMIT');
    return r;
  } catch (e) {
    conn().exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

// ---- settings (JSON values) ----
function getSetting(key, fallback = null) {
  const r = get('SELECT value FROM settings WHERE key = ?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return fallback; }
}
function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value));
  return value;
}

const now = () => new Date().toISOString();

module.exports = { open, conn, get, all, run, tx, getSetting, setSetting, now, qrToken, fillQrTokens };
