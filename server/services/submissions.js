'use strict';
// Round 2 (Grand Theft Auto) character submissions. Each crew keeps one submission: character name, backstory,
// origin, the AI-generated character image and the TRELLIS 3D model video. When the crew presses "Submit for
// judging" it is locked (HQ can reopen it). Files live under DATA_DIR/uploads/r2/team-<id>/ and are only served
// to HQ, to the crew that uploaded them, or (once AI scores are in) to everyone for the top crews' showcase.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db/db');
const config = require('../config');
const settings = require('./settings');
const { str, HttpError } = require('../lib/http');

const UPLOAD_ROOT = path.join(config.DATA_DIR, 'uploads', 'r2');
// kind → allowed extensions + MIME types. Bytes are checked too, so a renamed file can't slip through.
const KINDS = {
  image: { label: 'character image', col: 'file', types: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' } },
  video: { label: '3D model video', col: 'video', types: { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' } },
};
const EXTENSIONS = { image: Object.keys(KINDS.image.types), video: Object.keys(KINDS.video.types) };

const teamDir = (teamId) => path.join(UPLOAD_ROOT, `team-${Number(teamId)}`);
const extOf = (name) => (path.extname(String(name || '')).slice(1) || '').toLowerCase();
const kindOf = (k) => { if (!KINDS[k]) throw new HttpError(404, 'Unknown file slot'); return KINDS[k]; };

/** Magic-byte check: PNG / JPEG for images, MP4/MOV (ftyp box) or WebM (EBML) for videos. */
function sniff(kind, buf) {
  if (kind === 'image') {
    if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) return 'png';
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    return null;
  }
  if (buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  if (buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  return null;
}

function row(teamId) { return db.get('SELECT * FROM r2_submissions WHERE team_id = ?', teamId); }
const fileMeta = (r, col) => (r?.[`${col}_name`] ? { name: r[`${col}_name`], size: r[`${col}_size`], type: r[`${col}_type`], uploadedAt: r[`${col}_uploaded_at`] } : null);
const isComplete = (r) => !!(r && r.title && r.description && r.file_stored && r.video_stored);
const missingParts = (r) => [
  !r?.title && 'character name', !r?.description && 'backstory', !r?.file_stored && 'character image', !r?.video_stored && '3D model video',
].filter(Boolean);

/** What the crew itself sees (no storage paths, no HQ review notes). */
function teamView(teamId) {
  const s = row(teamId);
  if (!s) return null;
  return {
    title: s.title, backstory: s.description, origin: s.origin || '',
    image: fileMeta(s, 'file'), video: fileMeta(s, 'video'),
    version: s.version, reviewed: !!s.reviewed, createdAt: s.created_at, updatedAt: s.updated_at,
    submittedAt: s.submitted_at || null, complete: isComplete(s), missing: missingParts(s),
  };
}

/** HQ view: every crew in Round 2 with its submission (or none). */
function list() {
  const rows = db.all(`SELECT t.id AS tid, t.name, t.color, t.status, t.in_round2, s.*
                       FROM teams t LEFT JOIN r2_submissions s ON s.team_id = t.id
                       WHERE t.in_round2 = 1 OR s.team_id IS NOT NULL ORDER BY s.updated_at IS NULL, s.updated_at DESC, t.name`);
  return rows.map((r) => ({
    teamId: r.tid, name: r.name, color: r.color, status: r.status,
    submitted: !!r.created_at,
    title: r.title || '', backstory: r.description || '', origin: r.origin || '',
    image: fileMeta(r, 'file'), video: fileMeta(r, 'video'),
    complete: isComplete(r), missing: r.created_at ? missingParts(r) : [], submittedAt: r.submitted_at || null,
    version: r.version || 0, reviewed: !!r.reviewed, reviewNote: r.review_note || '', reviewedBy: r.reviewed_by || '',
    createdAt: r.created_at || null, updatedAt: r.updated_at || null,
  }));
}

const GRACE_MS = 60_000; // uploads that started before the buzzer still land

/** hidden (theme secret) | running (timer counting) | ended (time's up) | open (revealed, no timer) */
function phase(cfg = settings.get('round2'), now = Date.now()) {
  if (!cfg.themeRevealed) return 'hidden';
  if (!cfg.endsAt) return 'open';
  return now < new Date(cfg.endsAt).getTime() ? 'running' : 'ended';
}

/** Throws unless this crew may change its submission right now. */
function assertCanSubmit(teamId) {
  const cfg = settings.get('round2');
  if (!cfg.themeRevealed) throw new HttpError(409, 'Round 2 has not started yet. Wait for HQ to reveal the theme.');
  if (cfg.endsAt && Date.now() > new Date(cfg.endsAt).getTime() + GRACE_MS) throw new HttpError(409, "Time's up! Round 2 submissions are closed.");
  if (!cfg.submissionsOpen) throw new HttpError(409, 'Round 2 submissions are closed.');
  const t = db.get('SELECT in_round2, status FROM teams WHERE id = ?', teamId);
  if (!t) throw new HttpError(404, 'Crew not found');
  if (!t.in_round2) throw new HttpError(403, 'Your crew is not entered in Round 2.');
  if (row(teamId)?.submitted_at) throw new HttpError(409, 'Your character is already submitted for judging. Ask HQ if you need to change it.');
  return cfg;
}

function ensureRow(teamId) {
  const now = db.now();
  db.run('INSERT INTO r2_submissions(team_id, created_at, updated_at) VALUES(?,?,?) ON CONFLICT(team_id) DO NOTHING', teamId, now, now);
}

/** Create or update the crew's character details. */
function saveDetails(teamId, body) {
  assertCanSubmit(teamId);
  const d = {
    title: str(body.title, 'Character name', { min: 2, max: 80 }),
    backstory: str(body.backstory, 'Backstory', { max: 3000, required: false }),
    origin: str(body.origin, 'Origin', { max: 1000, required: false }),
  };
  const now = db.now();
  db.run(`INSERT INTO r2_submissions(team_id, title, description, origin, created_at, updated_at) VALUES(?,?,?,?,?,?)
          ON CONFLICT(team_id) DO UPDATE SET title = excluded.title, description = excluded.description, origin = excluded.origin,
            updated_at = excluded.updated_at, version = version + 1, reviewed = 0`,
  teamId, d.title, d.backstory, d.origin, now, now);
  return teamView(teamId);
}

/** Store (or replace) the crew's image or video. `buf` is the raw request body. */
function storeFile(teamId, kind, originalName, buf) {
  const k = kindOf(kind);
  const cfg = assertCanSubmit(teamId);
  const name = path.basename(String(originalName || '')).replace(/[^\w.\- ()]+/g, '_').slice(0, 120);
  const ext = extOf(name);
  const allowed = EXTENSIONS[kind].map((e) => `.${e}`).join(' ');
  if (!name || !k.types[ext]) throw new HttpError(400, `The ${k.label} must be ${allowed}.`);
  if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'The file is empty.');
  if (buf.length > cfg.maxFileMB * 1024 * 1024) throw new HttpError(413, `File is larger than ${cfg.maxFileMB} MB. Compress it and try again.`);
  const real = sniff(kind, buf);
  if (!real) throw new HttpError(400, `That doesn't look like a real ${kind === 'image' ? 'PNG or JPG image' : 'MP4, MOV or WebM video'}.`);
  const storedExt = kind === 'image' ? real : ext; // trust the bytes for images (a .png that is really a JPEG)
  const type = kind === 'image' ? k.types[real] : k.types[ext];
  ensureRow(teamId);
  const dir = teamDir(teamId);
  fs.mkdirSync(dir, { recursive: true });
  const stored = `${kind}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${storedExt}`;
  fs.writeFileSync(path.join(dir, stored), buf);
  const c = k.col;
  const old = row(teamId)[`${c}_stored`];
  db.run(`UPDATE r2_submissions SET ${c}_name = ?, ${c}_stored = ?, ${c}_size = ?, ${c}_type = ?, ${c}_uploaded_at = ?,
          updated_at = ?, reviewed = 0 WHERE team_id = ?`,
  name, stored, buf.length, type, db.now(), db.now(), teamId);
  if (old && old !== stored) fs.rm(path.join(dir, old), { force: true }, () => {});
  return teamView(teamId);
}

function removeFile(teamId, kind) {
  const c = kindOf(kind).col;
  assertCanSubmit(teamId);
  const s = row(teamId);
  if (!s?.[`${c}_stored`]) return teamView(teamId);
  db.run(`UPDATE r2_submissions SET ${c}_name = NULL, ${c}_stored = NULL, ${c}_size = NULL, ${c}_type = NULL, ${c}_uploaded_at = NULL,
          updated_at = ?, reviewed = 0 WHERE team_id = ?`, db.now(), teamId);
  fs.rm(path.join(teamDir(teamId), s[`${c}_stored`]), { force: true }, () => {});
  return teamView(teamId);
}

/** Lock the submission in for AI judging. Everything has to be there. */
function finalize(teamId) {
  assertCanSubmit(teamId);
  const s = row(teamId);
  const missing = missingParts(s);
  if (missing.length) throw new HttpError(400, `Add your ${missing.join(', ')} before submitting.`);
  db.run('UPDATE r2_submissions SET submitted_at = ?, updated_at = ? WHERE team_id = ?', db.now(), db.now(), teamId);
  return teamView(teamId);
}

/** HQ: unlock a crew's submission so they can change it (while the round is still open). */
function reopen(teamId) {
  if (!row(teamId)) throw new HttpError(404, 'This crew has not submitted yet');
  db.run('UPDATE r2_submissions SET submitted_at = NULL WHERE team_id = ?', teamId);
}

/** Absolute path + metadata of a crew's image/video, or 404. */
function fileFor(teamId, kind = 'image') {
  const c = kindOf(kind).col;
  const s = row(teamId);
  if (!s?.[`${c}_stored`]) throw new HttpError(404, 'No file uploaded');
  const p = path.join(teamDir(teamId), s[`${c}_stored`]);
  if (!fs.existsSync(p)) throw new HttpError(404, 'File missing on the server');
  return { path: p, name: s[`${c}_name`], type: s[`${c}_type`], kind };
}

/**
 * Sends a stored file. Only allow-listed, byte-checked image/video types are ever stored, so they may be shown
 * inline (img/video tags); a download is the default. Range requests work, so videos seek on phones too.
 */
function send(res, f, { inline = false } = {}) {
  res.setHeader('Content-Type', f.type);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\w.\- ()]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.sendFile(f.path, { dotfiles: 'allow', cacheControl: false, lastModified: false }, (err) => {
    if (err && !res.headersSent) res.status(err.status || 500).json({ error: 'Could not send the file' });
  });
}

function setReview(teamId, { reviewed, note }, by) {
  const s = row(teamId);
  if (!s) throw new HttpError(404, 'This crew has not submitted yet');
  db.run('UPDATE r2_submissions SET reviewed = ?, review_note = ?, reviewed_by = ? WHERE team_id = ?',
    reviewed ? 1 : 0, str(note ?? s.review_note, 'Note', { max: 500, required: false }), reviewed ? by : '', teamId);
}

/** HQ: wipe a crew's submission (and its files). */
function remove(teamId) {
  db.run('DELETE FROM r2_submissions WHERE team_id = ?', teamId);
  removeTeamFiles(teamId);
}
function removeTeamFiles(teamId) { fs.rm(teamDir(teamId), { recursive: true, force: true }, () => {}); }
function removeAllFiles() { fs.rmSync(UPLOAD_ROOT, { recursive: true, force: true }); }

module.exports = {
  phase, EXTENSIONS, KINDS, teamView, list, saveDetails, storeFile, removeFile, finalize, reopen, fileFor, send, setReview, remove,
  removeTeamFiles, removeAllFiles, assertCanSubmit, row, isComplete,
};
