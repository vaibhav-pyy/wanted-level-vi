'use strict';
// Admin / judge API. Judges may score Rounds 1–2 and read standings; everything else is admin-only.
const express = require('express');
const crypto = require('node:crypto');
const db = require('../db/db');
const { h, str, num, oneOf, color, bool, id, HttpError } = require('../lib/http');
const { requireRole, hashSecret } = require('../lib/auth');
const events = require('../lib/events');
const activity = require('../lib/activity');
const settings = require('../services/settings');
const leaderboard = require('../services/leaderboard');
const blackbox = require('../services/blackbox');
const sequencer = require('../services/sequencer');
const registrations = require('../services/registrations');
const submissions = require('../services/submissions');
const r2judge = require('../services/r2judge');
const round1 = require('../services/round1');
const feedback = require('../services/feedback');
const llm = require('../llm');
const providers = require('../llm/providers');

const r = express.Router();
r.use(requireRole('admin', 'judge'));
const adminOnly = requireRole('admin');

const scoresChanged = () => { events.publish(['admin', 'public'], 'leaderboard', {}); };
const parseMembers = (t) => ({ ...t, members: JSON.parse(t.members || '[]'), qualified: !!t.qualified, in_round1: !!t.in_round1, in_round2: !!t.in_round2 });
const ROUNDS = ['registration', 'round1', 'round2', 'round3', 'complete'];

// ------------------------------------------------------------------ dashboard
// ------------------------------------------------------------------ crew feedback (admin)
r.get('/feedback', adminOnly, h((req, res) => res.json(feedback.summary())));
r.get('/feedback.csv', adminOnly, h((req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="wl6-feedback-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(feedback.csv());
}));

r.get('/overview', h((req, res) => {
  const lb = leaderboard.compute();
  const teams = db.get('SELECT COUNT(*) AS n FROM teams').n;
  const sum = (round) => db.get('SELECT COUNT(*) AS entries, COALESCE(SUM(points),0) AS points, COUNT(DISTINCT team_id) AS teams FROM score_entries WHERE round = ?', round);
  res.json({
    me: { role: req.session.role, name: req.session.name },
    event: settings.get('event'),
    counts: { teams, finalists: db.get('SELECT COUNT(*) AS n FROM final_teams').n, matches: db.get('SELECT COUNT(*) AS n FROM matches').n },
    round1: { ...sum(1), top: [...lb.rows].sort((a, b) => b.r1 - a.r1).slice(0, 3) },
    round2: { ...sum(2), top: [...lb.rows].sort((a, b) => b.r2 - a.r2).slice(0, 3) },
    leaderboard: lb,
    blackbox: { status: settings.get('blackbox').status, startedAt: settings.get('blackbox').startedAt, rankings: blackbox.rankings() },
    activity: activity.recent(25),
  });
}));
r.get('/activity', h((req, res) => res.json(activity.recent(Number(req.query.limit) || 100))));

// ------------------------------------------------------------------ settings
r.get('/settings', h((req, res) => res.json({ round1: settings.get('round1'), event: settings.get('event'), scoring: settings.get('scoring'), blackbox: settings.get('blackbox'), round2: settings.get('round2') })));
// Round 2 brief shown to crews: theme, instructions, deadline, submission window, upload cap and tool links.
const TOOL_KINDS = ['ai-open', 'ai-free', 'tool', 'share'];
r.put('/settings/round2', adminOnly, h((req, res) => {
  const b = req.body; const patch = {};
  if (b.theme !== undefined) patch.theme = str(b.theme, 'Theme', { max: 160, required: false });
  if (b.brief !== undefined) patch.brief = str(b.brief, 'Brief', { max: 2000, required: false });
  if (b.deadline !== undefined) patch.deadline = str(b.deadline, 'Deadline', { max: 60, required: false });
  if (b.submissionsOpen !== undefined) patch.submissionsOpen = bool(b.submissionsOpen);
  if (b.timerMinutes !== undefined) patch.timerMinutes = num(b.timerMinutes, 'Timer (minutes)', { min: 0, max: 600 });
  if (b.maxFileMB !== undefined) patch.maxFileMB = num(b.maxFileMB, 'Max file size (MB)', { min: 1, max: 200, int: true });
  if (b.showcaseCount !== undefined) patch.showcaseCount = num(b.showcaseCount, 'Showcase size', { min: 0, max: 20, int: true });
  if (Array.isArray(b.tools)) {
    if (b.tools.length > 30) throw new HttpError(400, 'At most 30 tools');
    patch.tools = b.tools.map((t) => {
      const url = str(t.url, 'Tool link', { min: 8, max: 300 });
      if (!/^https?:\/\//i.test(url)) throw new HttpError(400, `Tool link must start with https:// (${url})`);
      return { name: str(t.name, 'Tool name', { min: 1, max: 60 }), url, kind: TOOL_KINDS.includes(t.kind) ? t.kind : 'tool', note: str(t.note, 'Tool note', { max: 200, required: false }) };
    });
  }
  const before = settings.get('round2');
  const out = settings.update('round2', patch);
  if (patch.submissionsOpen !== undefined && patch.submissionsOpen !== before.submissionsOpen) {
    activity.log('r2', null, `Round 2 submissions ${patch.submissionsOpen ? 'opened' : 'closed'} by ${req.session.name}`);
  }
  events.publish(['admin', 'public'], 'round2', {});
  res.json(out);
}));
r.put('/settings/event', adminOnly, h((req, res) => {
  const b = req.body; const patch = {};
  if (b.name !== undefined) patch.name = str(b.name, 'Event name', { min: 1, max: 80 });
  if (b.organizer !== undefined) patch.organizer = str(b.organizer, 'Organizer', { max: 120, required: false });
  if (b.date !== undefined) patch.date = str(b.date, 'Date', { max: 40, required: false });
  if (b.venue !== undefined) patch.venue = str(b.venue, 'Venue', { max: 80, required: false });
  if (b.startPoint !== undefined) patch.startPoint = str(b.startPoint, 'Start point', { min: 1, max: 160 });
  if (b.currentRound !== undefined) patch.currentRound = oneOf(b.currentRound, 'Current round', ROUNDS);
  if (Array.isArray(b.contacts)) patch.contacts = b.contacts.slice(0, 6).map((c) => ({ name: str(c.name, 'Contact name', { max: 40, required: false }), phone: str(c.phone, 'Phone', { max: 30, required: false }) }));
  const out = settings.update('event', patch);
  if (patch.currentRound) activity.log('round', null, `Current round → ${patch.currentRound}`);
  events.publish(['admin', 'public'], 'round', {});
  res.json(out);
}));
r.put('/settings/scoring', adminOnly, h((req, res) => {
  const b = req.body; const patch = {};
  for (const k of ['r1Weight', 'r2Weight']) if (b[k] !== undefined) patch[k] = num(b[k], k, { min: 0, max: 100 });
  for (const k of ['r1WinPoints', 'r1DrawPoints', 'r1LossPoints']) if (b[k] !== undefined) patch[k] = num(b[k], k, { min: -1000, max: 1000 });
  if (b.qualifyCount !== undefined) patch.qualifyCount = num(b.qualifyCount, 'Qualifiers', { min: 1, max: 20, int: true });
  if (b.r2Aggregate !== undefined) patch.r2Aggregate = oneOf(b.r2Aggregate, 'Aggregation', ['average', 'sum']);
  if (Array.isArray(b.r2Criteria)) {
    patch.r2Criteria = b.r2Criteria.slice(0, 10).map((c, i) => ({
      key: (str(c.key || c.label, 'Criterion key', { min: 1, max: 30 }).toLowerCase().replace(/[^a-z0-9]+/g, '_')) || `c${i}`,
      label: str(c.label, 'Criterion label', { min: 1, max: 40 }), max: num(c.max, 'Criterion max', { min: 1, max: 1000 }),
    }));
  }
  const out = settings.update('scoring', patch); scoresChanged(); res.json(out);
}));
r.put('/settings/blackbox', adminOnly, h((req, res) => {
  const b = req.body; const patch = {};
  for (const k of ['jailbreakEveryCheckpoint', 'autoRedAlert', 'verifyReveal']) if (b[k] !== undefined) patch[k] = bool(b[k]);
  if (b.redAlertAfter !== undefined) patch.redAlertAfter = num(b.redAlertAfter, 'Red alert after', { min: 1, max: 50, int: true });
  if (b.checkMode !== undefined) patch.checkMode = oneOf(b.checkMode, 'Check-in mode', ['qr', 'code']);
  if (b.wrongCodeLimit !== undefined) patch.wrongCodeLimit = num(b.wrongCodeLimit, 'Wrong-code limit', { min: 1, max: 50, int: true });
  if (b.lockoutSeconds !== undefined) patch.lockoutSeconds = num(b.lockoutSeconds, 'Lockout', { min: 0, max: 3600, int: true });
  if (b.chatHistory !== undefined) patch.chatHistory = num(b.chatHistory, 'Chat history', { min: 0, max: 60, int: true });
  if (b.chatPerMinute !== undefined) patch.chatPerMinute = num(b.chatPerMinute, 'Chat rate', { min: 1, max: 120, int: true });
  if (b.maxMessageLength !== undefined) patch.maxMessageLength = num(b.maxMessageLength, 'Max message length', { min: 50, max: 4000, int: true });
  res.json(settings.update('blackbox', patch));
}));

// ------------------------------------------------------------------ teams
r.get('/teams', h((req, res) => {
  res.json(db.all('SELECT id, name, tag, color, members, login_code, status, in_round1, in_round2, qualified, pass_id, registered_at, created_at FROM teams ORDER BY name').map(parseMembers));
}));
function teamBody(b, partial = false) {
  const out = {};
  if (!partial || b.name !== undefined) out.name = str(b.name, 'Team name', { min: 2, max: 40 });
  if (!partial || b.tag !== undefined) out.tag = str(b.tag, 'Tag', { max: 6, required: false }).toUpperCase();
  if (!partial || b.color !== undefined) out.color = color(b.color);
  if (!partial || b.members !== undefined) {
    const m = Array.isArray(b.members) ? b.members : [];
    if (m.length > 8) throw new HttpError(400, 'At most 8 members per crew');
    out.members = JSON.stringify(m.map((x) => ({ name: str(x.name, 'Member name', { min: 1, max: 60 }), usn: str(x.usn, 'USN', { max: 20, required: false }),
      phone: str(x.phone, 'Phone', { max: 20, required: false }), email: str(x.email, 'Email', { max: 120, required: false }) })));
  }
  if (b.login_code !== undefined) out.login_code = str(b.login_code, 'Crew code', { min: 3, max: 20 }).toUpperCase().replace(/\s+/g, '');
  // Pass ID = the crew's password (username = crew name). Blank clears it (crew then signs in with code/name + PIN).
  if (b.pass_id !== undefined) out.pass_id = str(b.pass_id, 'Pass ID', { max: 40, required: false }).toUpperCase().replace(/\s+/g, '') || null;
  if (b.status !== undefined) out.status = oneOf(b.status, 'Status', ['active', 'disqualified']);
  if (b.in_round1 !== undefined) out.in_round1 = bool(b.in_round1) ? 1 : 0;
  if (b.in_round2 !== undefined) out.in_round2 = bool(b.in_round2) ? 1 : 0;
  return out;
}
const newPin = () => String(crypto.randomInt(1000, 10000));
function uniqueCode(base) {
  let code = (base || 'CREW').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'CREW';
  let c = code; let i = 2;
  while (db.get('SELECT id FROM teams WHERE login_code = ?', c)) c = `${code}${i++}`;
  return c;
}
r.post('/teams', adminOnly, h((req, res) => {
  const b = teamBody(req.body);
  if (db.get('SELECT id FROM teams WHERE name = ?', b.name)) throw new HttpError(409, 'A crew with that name already exists');
  const login = b.login_code || uniqueCode(b.tag || b.name);
  if (db.get('SELECT id FROM teams WHERE login_code = ?', login)) throw new HttpError(409, 'Crew code already in use');
  if (b.pass_id && db.get('SELECT id FROM teams WHERE pass_id = ? COLLATE NOCASE', b.pass_id)) throw new HttpError(409, 'That Pass ID belongs to another crew');
  const pin = req.body.pin ? str(req.body.pin, 'PIN', { min: 4, max: 12 }) : newPin();
  const info = db.run('INSERT INTO teams(name, tag, color, members, login_code, pin_hash, pass_id) VALUES(?,?,?,?,?,?,?)',
    b.name, b.tag || b.name.slice(0, 3).toUpperCase(), b.color, b.members, login, hashSecret(pin), b.pass_id || null);
  activity.log('team', Number(info.lastInsertRowid), `Crew registered: ${b.name}`);
  scoresChanged();
  res.status(201).json({ id: Number(info.lastInsertRowid), login_code: login, pin, pass_id: b.pass_id || null });
}));
// Registration-form CSV import: preview (apply=false) shows exactly what would change; apply=true writes it.
// Keyed on Pass ID, so re-uploading a newer export updates crews in place instead of duplicating them.
r.post('/teams/import', adminOnly, h((req, res) => {
  const csv = str(req.body.csv, 'CSV file', { min: 1, max: 2_000_000, trim: false });
  if (!bool(req.body.apply)) return res.json(registrations.plan(csv));
  const result = registrations.apply(csv);
  const s = result.summary;
  activity.log('team', null, `Registrations imported by ${req.session.name}: ${s.create} new, ${s.update} updated, ${s.unchanged} unchanged${s.errors ? `, ${s.errors} rejected` : ''}`);
  scoresChanged(); // admin screens and crew phones reload names/members on this event
  res.json(result);
}));
r.put('/teams/:id', adminOnly, h((req, res) => {
  const tid = id(req.params.id);
  if (!db.get('SELECT id FROM teams WHERE id = ?', tid)) throw new HttpError(404, 'Team not found');
  const b = teamBody(req.body, true);
  if (b.name && db.get('SELECT id FROM teams WHERE name = ? AND id <> ?', b.name, tid)) throw new HttpError(409, 'Name already taken');
  if (b.login_code && db.get('SELECT id FROM teams WHERE login_code = ? AND id <> ?', b.login_code, tid)) throw new HttpError(409, 'Crew code already taken');
  if (b.pass_id && db.get('SELECT id FROM teams WHERE pass_id = ? COLLATE NOCASE AND id <> ?', b.pass_id, tid)) throw new HttpError(409, 'That Pass ID belongs to another crew');
  const keys = Object.keys(b);
  if (keys.length) db.run(`UPDATE teams SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => b[k]), tid);
  if (b.status === 'disqualified') events.disconnect(`team:${tid}`); // their next request is refused too
  scoresChanged();
  res.json({ ok: true });
}));
r.post('/teams/:id/pin', adminOnly, h((req, res) => {
  const tid = id(req.params.id);
  const pin = req.body.pin ? str(req.body.pin, 'PIN', { min: 4, max: 12 }) : newPin();
  const x = db.run('UPDATE teams SET pin_hash = ? WHERE id = ?', hashSecret(pin), tid);
  if (!x.changes) throw new HttpError(404, 'Team not found');
  res.json({ pin });
}));
r.delete('/teams/:id', adminOnly, h((req, res) => {
  const tid = id(req.params.id);
  if (['live', 'paused'].includes(settings.get('blackbox').status) && db.get('SELECT 1 AS x FROM final_teams WHERE team_id = ?', tid)) {
    throw new HttpError(409, 'This crew is in the live final round. End the round first.');
  }
  const t = db.get('SELECT name FROM teams WHERE id = ?', tid);
  if (!t) throw new HttpError(404, 'Team not found');
  db.run('DELETE FROM teams WHERE id = ?', tid);
  submissions.removeTeamFiles(tid);
  events.disconnect(`team:${tid}`);
  activity.log('team', null, `Crew removed: ${t.name}`);
  scoresChanged(); res.json({ ok: true });
}));

// ------------------------------------------------------------------ scores (shared R1/R2)
function entries(round) {
  return db.all(`SELECT s.*, t.name AS team_name FROM score_entries s JOIN teams t ON t.id = s.team_id WHERE s.round = ? ORDER BY s.id DESC`, round)
    .map((e) => ({ ...e, criteria: e.criteria ? JSON.parse(e.criteria) : null }));
}
function roundTeams(round) {
  const col = round === 1 ? 'in_round1' : 'in_round2';
  return db.all(`SELECT id, name, tag, color, status FROM teams WHERE ${col} = 1 AND status = 'active' ORDER BY name`);
}
function ranking(round) {
  const lb = leaderboard.compute().rows.filter((x) => !x.disqualified);
  const k = round === 1 ? 'r1' : 'r2';
  return lb.map((x) => ({ teamId: x.teamId, name: x.name, color: x.color, score: x[k], count: round === 1 ? x.r1Entries : x.r2Judges }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
// Round 2 points come from the AI judge import (admin only). Judges can view and review submissions, not score them.
const isJudge = (req) => req.session.role === 'judge';
function assertCanChangeScore(req, e) {
  // Round 2 is scored by the AI judge (imported by an admin); judges review submissions but don't score them.
  if (isJudge(req) && e.round === 2) throw new HttpError(403, 'Round 2 scores come from the AI judge. Only an admin can change them.');
}

r.put('/scores/:id', h((req, res) => {
  const sid = id(req.params.id);
  const e = db.get('SELECT * FROM score_entries WHERE id = ?', sid);
  if (!e) throw new HttpError(404, 'Score entry not found');
  assertCanChangeScore(req, e);
  if (e.round === 2) {
    // R2 points are always derived from the capped criteria, never set directly.
    if (!req.body.criteria) throw new HttpError(400, 'Round 2 scorecards are edited through their criteria.');
    const { points, criteria } = scoreCriteria(req.body.criteria);
    const judge = isJudge(req) ? e.judge : str(req.body.judge ?? e.judge, 'Judge', { max: 60, required: false });
    db.run('UPDATE score_entries SET points = ?, criteria = ?, feedback = ?, judge = ? WHERE id = ?', points, JSON.stringify(criteria),
      str(req.body.feedback ?? e.feedback, 'Feedback', { max: 1000, required: false }), judge, sid);
  } else {
    db.run('UPDATE score_entries SET points = ?, label = ?, feedback = ? WHERE id = ?', num(req.body.points ?? e.points, 'Points', { min: -10000, max: 10000 }),
      str(req.body.label ?? e.label, 'Label', { max: 80, required: false }), str(req.body.feedback ?? e.feedback, 'Feedback', { max: 1000, required: false }), sid);
  }
  activity.log('score', e.team_id, `Score entry #${sid} edited (R${e.round}) by ${req.session.name}`);
  scoresChanged(); res.json({ ok: true });
}));
r.delete('/scores/:id', h((req, res) => {
  const sid = id(req.params.id);
  const e = db.get('SELECT * FROM score_entries WHERE id = ?', sid);
  if (!e) throw new HttpError(404, 'Score entry not found');
  assertCanChangeScore(req, e);
  db.run('DELETE FROM score_entries WHERE id = ?', sid);
  activity.log('score', e.team_id, `Score entry #${sid} deleted (R${e.round}) by ${req.session.name}`);
  scoresChanged(); res.json({ ok: true });
}));

// ------------------------------------------------------------------ Round 1: Mission Mayhem
r.get('/round1', h((req, res) => {
  res.json({
    teams: roundTeams(1).map((t) => ({ ...t, size: round1.sizeOf(db.get('SELECT members FROM teams WHERE id = ?', t.id)) })),
    entries: entries(1), ranking: ranking(1), scoring: settings.get('scoring'), round1: settings.get('round1'), latestDraw: round1.latestDraw(), cards: round1.cards(),
    matches: round1.matchRows().map(({ cop_members: cm, robber_members: rm, ...m }) => ({ ...m, cop_size: round1.sizeOf({ members: cm }), robber_size: round1.sizeOf({ members: rm }) })),
  });
}));
const r1Changed = () => { events.publish(['admin', 'public'], 'round1', {}); };
// Mini-games + number of slots (admin).
r.put('/settings/round1', adminOnly, h((req, res) => {
  const b = req.body; const patch = {};
  if (b.slotCount !== undefined) patch.slotCount = num(b.slotCount, 'Slots', { min: 1, max: 20, int: true });
  if (b.pairsPerSlot !== undefined) patch.pairsPerSlot = num(b.pairsPerSlot, 'Pairs per slot', { min: 1, max: 50, int: true });
  if (Array.isArray(b.games)) {
    if (!b.games.length || b.games.length > 20) throw new HttpError(400, 'Add between 1 and 20 mini-games');
    const names = new Set();
    patch.games = b.games.map((g) => {
      const name = str(g.name, 'Game name', { min: 1, max: 40 });
      if (names.has(name.toLowerCase())) throw new HttpError(400, `Two games are called ${name}`);
      names.add(name.toLowerCase());
      const mode = oneOf(g.mode || 'winloss', 'Scoring', ['winloss', 'count']);
      return { name, description: str(g.description, 'Game description', { max: 400, required: false }), mode,
        unit: mode === 'count' ? str(g.unit, 'Unit', { max: 30, required: false }) || 'point' : '',
        pointsEach: mode === 'count' ? num(g.pointsEach, 'Points each', { min: 0, max: 1000 }) : 0 };
    });
  }
  const out = settings.update('round1', patch); r1Changed(); res.json(out);
}));
// Random slot draw: preview (apply:false) returns a fresh draw; apply:true saves the draw HQ previewed.
r.post('/round1/draw', adminOnly, h((req, res) => {
  if (!bool(req.body.apply)) return res.json(round1.plan());
  const out = round1.apply(req.body.plan);
  activity.log('score', null, `R1 slot draw saved by ${req.session.name}: ${out.pairs} pairs, ${out.created} games${out.sittingOut.length ? ` · sitting out: ${out.sittingOut.join(', ')}` : ''}`);
  r1Changed(); scoresChanged(); res.json(out);
}));
// Call a slot up: crews in it get an alert on their phones. slot:null clears it.
r.post('/round1/call', h((req, res) => {
  const slot = req.body.slot === null || req.body.slot === '' ? null : num(req.body.slot, 'Slot', { min: 1, max: 20, int: true });
  settings.update('round1', { calledSlot: slot, calledAt: slot ? new Date().toISOString() : null });
  if (slot) activity.log('score', null, `R1 slot ${slot} called up by ${req.session.name}`);
  r1Changed(); res.json({ ok: true });
}));
r.post('/round1/entries', h((req, res) => {
  const tid = id(req.body.teamId, 'Team');
  if (!db.get('SELECT id FROM teams WHERE id = ?', tid)) throw new HttpError(404, 'Team not found');
  const points = num(req.body.points, 'Points', { min: -10000, max: 10000 });
  const label = str(req.body.label, 'Mini-game / reason', { max: 80, required: false }) || 'Manual points';
  db.run('INSERT INTO score_entries(team_id, round, points, label, created_by) VALUES(?,?,?,?,?)', tid, 1, points, label, req.session.name);
  activity.log('score', tid, `R1 ${points >= 0 ? '+' : ''}${points} → ${db.get('SELECT name FROM teams WHERE id = ?', tid).name} (${label})`);
  scoresChanged(); res.status(201).json({ ok: true });
}));
r.post('/round1/matches', h((req, res) => {
  const game = str(req.body.game, 'Mini-game', { min: 1, max: 60 });
  const cop = id(req.body.copTeamId, 'Cops team'); const rob = id(req.body.robberTeamId, 'Robbers team');
  if (cop === rob) throw new HttpError(400, 'A crew cannot play against itself');
  for (const [tid, side] of [[cop, 'Cops'], [rob, 'Robbers']]) {
    const t = db.get('SELECT status FROM teams WHERE id = ?', tid);
    if (!t) throw new HttpError(404, `${side} crew not found`);
    if (t.status !== 'active') throw new HttpError(409, `${side} crew is disqualified`);
  }
  const slot = req.body.slot ? num(req.body.slot, 'Slot', { min: 1, max: 20, int: true }) : null;
  const info = db.run('INSERT INTO matches(game, cop_team_id, robber_team_id, slot, draw_no) VALUES(?,?,?,?,?)', game, cop, rob, slot, slot ? round1.latestDraw() || 1 : null);
  r1Changed();
  res.status(201).json({ id: Number(info.lastInsertRowid) });
}));
r.post('/round1/matches/auto', h((req, res) => {
  const game = str(req.body.game, 'Mini-game', { min: 1, max: 60 });
  const teams = roundTeams(1).map((t) => t.id);
  for (let i = teams.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [teams[i], teams[j]] = [teams[j], teams[i]]; }
  let n = 0;
  db.tx(() => { for (let i = 0; i + 1 < teams.length; i += 2) { db.run('INSERT INTO matches(game, cop_team_id, robber_team_id) VALUES(?,?,?)', game, teams[i], teams[i + 1]); n++; } });
  res.json({ created: n, bye: teams.length % 2 ? db.get('SELECT name FROM teams WHERE id = ?', teams[teams.length - 1]).name : null });
}));
r.put('/round1/matches/:id/result', h((req, res) => {
  const mid = id(req.params.id);
  const m = db.get('SELECT * FROM matches WHERE id = ?', mid);
  if (!m) throw new HttpError(404, 'Match not found');
  const s = settings.get('scoring');
  const game = round1.gameByName(m.game);
  if (game?.mode === 'count' && req.body.copCount !== undefined && req.body.robberCount !== undefined) {
    // e.g. ERROR404: points = errors found × points each; more found wins
    const cc = num(req.body.copCount, `${game.unit} (cops)`, { min: 0, max: 1000 }); const rc = num(req.body.robberCount, `${game.unit} (robbers)`, { min: 0, max: 1000 });
    req.body.winner = cc === rc ? 'draw' : cc > rc ? 'cops' : 'robbers';
    req.body.copPoints = cc * game.pointsEach; req.body.robberPoints = rc * game.pointsEach;
  }
  const winner = oneOf(req.body.winner, 'Winner', ['cops', 'robbers', 'draw']);
  const def = { cops: [s.r1WinPoints, s.r1LossPoints], robbers: [s.r1LossPoints, s.r1WinPoints], draw: [s.r1DrawPoints, s.r1DrawPoints] }[winner];
  const cp = req.body.copPoints !== undefined && req.body.copPoints !== '' ? num(req.body.copPoints, 'Cop points') : def[0];
  const rp = req.body.robberPoints !== undefined && req.body.robberPoints !== '' ? num(req.body.robberPoints, 'Robber points') : def[1];
  db.tx(() => {
    db.run('DELETE FROM score_entries WHERE match_id = ?', mid);
    db.run(`UPDATE matches SET status = 'done', winner = ?, cop_points = ?, robber_points = ? WHERE id = ?`, winner, cp, rp, mid);
    db.run('INSERT INTO score_entries(team_id, round, points, label, match_id, created_by) VALUES(?,?,?,?,?,?)', m.cop_team_id, 1, cp, `${m.game} — Cops`, mid, req.session.name);
    db.run('INSERT INTO score_entries(team_id, round, points, label, match_id, created_by) VALUES(?,?,?,?,?,?)', m.robber_team_id, 1, rp, `${m.game} — Robbers`, mid, req.session.name);
  });
  activity.log('score', null, `R1 ${m.game}: ${winner.toUpperCase()} ${winner === 'draw' ? '' : 'win'} (+${cp} / +${rp})`);
  scoresChanged(); r1Changed(); res.json({ ok: true });
}));
r.delete('/round1/matches/:id', h((req, res) => {
  db.run('DELETE FROM matches WHERE id = ?', id(req.params.id)); // cascades to its score entries
  scoresChanged(); r1Changed(); res.json({ ok: true });
}));

// ------------------------------------------------------------------ Round 2: Grand Theft Auto (3D NPC)
function scoreCriteria(input) {
  const crit = settings.get('scoring').r2Criteria;
  const criteria = {}; let points = 0;
  for (const c of crit) {
    const v = num(input?.[c.key], c.label, { min: 0, max: c.max });
    criteria[c.key] = v; points += v;
  }
  return { points, criteria };
}
r.get('/round2', h((req, res) => res.json({
  teams: roundTeams(2), entries: entries(2), ranking: ranking(2), scoring: settings.get('scoring'),
  submissions: submissions.list(), round2: settings.get('round2'), round2Phase: submissions.phase(), serverNow: new Date().toISOString(),
  judgingPrompt: r2judge.prompt(), entrants: r2judge.entrants().length,
})));
// Submitted characters: admins and judges can both open and review them. ?kind=image|video, ?inline=1 to view.
r.get('/round2/submissions/:teamId/file', h((req, res) => {
  submissions.send(res, submissions.fileFor(id(req.params.teamId), req.query.kind === 'video' ? 'video' : 'image'), { inline: req.query.inline === '1' });
}));
// AI judging: one PDF with the instructions and every crew's picture + story, for any AI chat to score.
r.get('/round2/judging-pack', h(async (req, res) => {
  const pdf = await r2judge.buildPack();
  activity.log('r2', null, `R2 AI judging pack downloaded by ${req.session.name}`);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="wl6-round2-judging-pack.pdf"');
  res.send(pdf);
}));
// The AI's score file: apply:false previews, apply:true replaces those crews' R2 scores with the AI scorecard.
r.post('/round2/ai-scores', adminOnly, h((req, res) => {
  const text = str(req.body.text, 'Score file', { min: 2, max: 90_000 });
  if (!bool(req.body.apply)) return res.json(r2judge.plan(text));
  const out = r2judge.apply(text, req.session.name);
  activity.log('score', null, `R2 AI scores imported for ${out.valid} crews by ${req.session.name}`);
  scoresChanged();
  events.publish(['admin', 'public'], 'round2', { scored: true });
  res.json(out);
}));
r.post('/round2/submissions/:teamId/reopen', adminOnly, h((req, res) => {
  const tid = id(req.params.teamId);
  submissions.reopen(tid);
  activity.log('r2', tid, `R2 submission reopened for changes by ${req.session.name}`);
  events.publish('admin', 'round2', { teamId: tid }); events.publish(`team:${tid}`, 'round2', {});
  res.json({ ok: true });
}));
// Theme reveal + build timer. Crews get the theme and the countdown live over SSE.
r.post('/round2/control', adminOnly, h((req, res) => {
  const action = oneOf(req.body.action, 'Action', ['start', 'extend', 'end', 'hide']);
  const cfg = settings.get('round2'); const now = Date.now(); const patch = {};
  if (action === 'start') {
    if (req.body.theme !== undefined) patch.theme = str(req.body.theme, 'Theme', { max: 160, required: false });
    const theme = patch.theme ?? cfg.theme;
    if (!theme) throw new HttpError(400, 'Set the character theme before revealing it.');
    const minutes = num(req.body.minutes ?? cfg.timerMinutes, 'Minutes', { min: 0, max: 600 });
    Object.assign(patch, { themeRevealed: true, timerMinutes: minutes, startedAt: new Date(now).toISOString(),
      endsAt: minutes > 0 ? new Date(now + minutes * 60_000).toISOString() : null, submissionsOpen: true });
  } else if (action === 'extend') {
    if (!cfg.themeRevealed) throw new HttpError(409, 'Reveal the theme first.');
    const minutes = num(req.body.minutes ?? 5, 'Minutes', { min: 1, max: 600 });
    const from = cfg.endsAt && new Date(cfg.endsAt).getTime() > now ? new Date(cfg.endsAt).getTime() : now;
    patch.endsAt = new Date(from + minutes * 60_000).toISOString(); patch.submissionsOpen = true;
  } else if (action === 'end') {
    if (!cfg.themeRevealed) throw new HttpError(409, 'Round 2 has not started.');
    patch.endsAt = new Date(now).toISOString();
  } else if (action === 'hide') {
    Object.assign(patch, { themeRevealed: false, startedAt: null, endsAt: null });
  }
  const out = settings.update('round2', patch);
  const msg = { start: `Round 2 theme revealed: "${out.theme}"${out.endsAt ? ` · ${out.timerMinutes} min timer started` : ''}`,
    extend: 'Round 2 timer extended', end: "Round 2 timer stopped: time's up", hide: 'Round 2 theme hidden and timer reset' }[action];
  activity.log('r2', null, `${msg} (${req.session.name})`);
  events.publish(['admin', 'public'], 'round2', { action });
  res.json({ round2: out, phase: submissions.phase(out) });
}));
r.put('/round2/submissions/:teamId/review', h((req, res) => {
  const tid = id(req.params.teamId);
  submissions.setReview(tid, { reviewed: bool(req.body.reviewed), note: req.body.note }, req.session.name);
  events.publish('admin', 'round2', { teamId: tid });
  res.json({ ok: true });
}));
r.delete('/round2/submissions/:teamId', adminOnly, h((req, res) => {
  const tid = id(req.params.teamId);
  submissions.remove(tid);
  activity.log('r2', tid, `R2 submission cleared by ${req.session.name}`);
  events.publish('admin', 'round2', { teamId: tid }); events.publish(`team:${tid}`, 'round2', {});
  res.json({ ok: true });
}));
// Manual R2 scorecard (admin override; the AI judge import is the normal path).
r.post('/round2/entries', adminOnly, h((req, res) => {
  const tid = id(req.body.teamId, 'Team');
  if (!db.get('SELECT id FROM teams WHERE id = ?', tid)) throw new HttpError(404, 'Team not found');
  // A judge always scores as themself; only admins may enter a scorecard under another judge's name.
  const judge = isJudge(req) ? req.session.name : str(req.body.judge, 'Judge', { min: 1, max: 60 });
  const { points, criteria } = scoreCriteria(req.body.criteria);
  const feedback = str(req.body.feedback, 'Feedback', { max: 1000, required: false });
  const existing = db.get('SELECT id FROM score_entries WHERE round = 2 AND team_id = ? AND judge = ? COLLATE NOCASE', tid, judge);
  if (existing) {
    db.run('UPDATE score_entries SET points = ?, criteria = ?, feedback = ? WHERE id = ?', points, JSON.stringify(criteria), feedback, existing.id);
  } else {
    db.run('INSERT INTO score_entries(team_id, round, points, label, criteria, feedback, judge, created_by) VALUES(?,?,?,?,?,?,?,?)',
      tid, 2, points, 'NPC presentation', JSON.stringify(criteria), feedback, judge, req.session.name);
  }
  activity.log('score', tid, `R2 ${judge} scored ${db.get('SELECT name FROM teams WHERE id = ?', tid).name}: ${points}`);
  scoresChanged(); res.status(201).json({ ok: true, points, updated: !!existing });
}));

// ------------------------------------------------------------------ leaderboard & qualifiers
r.get('/leaderboard', h((req, res) => res.json(leaderboard.compute())));
r.post('/qualifiers', adminOnly, h((req, res) => {
  const ids = Array.isArray(req.body.teamIds) ? req.body.teamIds.map((x) => id(x, 'Team')) : [];
  blackbox.setFinalists(ids); res.json({ ok: true });
}));
r.post('/qualifiers/auto', adminOnly, h((req, res) => {
  const ids = leaderboard.compute().rows.filter((x) => x.projectedQualifier).map((x) => x.teamId);
  blackbox.setFinalists(ids); res.json({ ok: true, teamIds: ids });
}));

// ------------------------------------------------------------------ Project Blackbox: setup
r.use('/blackbox', adminOnly);
r.use('/checkpoints', adminOnly);
r.use('/characters', adminOnly);
r.use('/llm', adminOnly);

r.get('/blackbox', h((req, res) => {
  const cps = blackbox.checkpoints();
  const finals = blackbox.finalRows();
  res.json({
    settings: settings.get('blackbox'),
    startPoint: settings.get('event').startPoint,
    checkpoints: cps,
    characters: db.all('SELECT * FROM characters ORDER BY id'),
    finalists: finals.map((f) => ({ teamId: f.team_id, name: f.name, color: f.color, slot: f.slot, sequence: f.sequence, characterId: f.character_id, finishCode: f.finish_code, status: f.status })),
    analysis: sequencer.analyze(finals.map((f) => f.sequence), cps.map((c) => c.id)),
    readiness: blackbox.readiness(),
    leaderboard: leaderboard.compute().rows.filter((x) => !x.disqualified).map((x) => ({ teamId: x.teamId, name: x.name, total: x.total, rank: x.rank, projectedQualifier: x.projectedQualifier, qualified: x.qualified })),
  });
}));
r.post('/blackbox/analyze', h((req, res) => {
  const cps = blackbox.checkpoints().map((c) => c.id);
  res.json(sequencer.analyze((req.body.sequences || []).map((s) => (s || []).map(Number)), cps));
}));
r.put('/blackbox/routes', h((req, res) => res.json(blackbox.setRoutes(req.body.routes || {}, { force: bool(req.body.force) }))));
r.post('/blackbox/routes/auto', h((req, res) => res.json(blackbox.autoRoutes())));
// Failsafe: leak every crew's whole route at once (also fires by itself when the AI keeps failing). Undo = reset the round.
r.post('/blackbox/redalert', h((req, res) => {
  if (req.body.confirm !== 'RED') throw new HttpError(400, 'Type RED to confirm.');
  const fired = blackbox.redAlert(str(req.body.reason, 'Reason', { max: 200, required: false }) || `triggered by ${req.session.name}`, req.session.name);
  res.json({ ok: true, fired });
}));
r.put('/blackbox/teams/:id', h((req, res) => {
  const b = {};
  if (req.body.characterId !== undefined) b.characterId = id(req.body.characterId, 'Character');
  if (req.body.finishCode !== undefined) b.finishCode = str(req.body.finishCode, 'Finish code', { max: 30, required: false });
  blackbox.setTeamConfig(id(req.params.id), b); res.json({ ok: true });
}));
r.post('/blackbox/codes/generate', h((req, res) => res.json({ generated: blackbox.generateCodes({ overwrite: bool(req.body.overwrite) }) })));
r.get('/blackbox/codes', h((req, res) => res.json(blackbox.codeSheet())));
r.put('/blackbox/codes', h((req, res) => {
  blackbox.setCode(id(req.body.teamId, 'Team'), id(req.body.checkpointId, 'Checkpoint'), str(req.body.code, 'Code', { max: 30, required: false }));
  res.json({ ok: true });
}));

// Project Blackbox: live control
// Printable QR codes. `url` = the address crews' phones use (defaults to this server's LAN address).
function lanUrls(req) {
  const port = req.socket.localPort;
  const ips = Object.values(require('node:os').networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${port}`);
  return [...new Set([settings.get('event').publicUrl, ...ips, `${req.protocol}://${req.get('host')}`].filter(Boolean))];
}
r.get('/blackbox/qr', h(async (req, res) => {
  const suggestions = lanUrls(req);
  let url = str(req.query.url || suggestions[0], 'Public URL', { max: 200 }).replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new HttpError(400, 'Public URL must look like http://192.168.1.20:3000');
  if (req.query.url) settings.update('event', { publicUrl: url });
  res.json({ url, suggestions, items: await blackbox.qrSheet(url), checkMode: settings.get('blackbox').checkMode });
}));
r.post('/blackbox/qr/regenerate', h((req, res) => {
  if (req.body.confirm !== 'NEW') throw new HttpError(400, 'Send confirm:"NEW" to replace every QR code');
  blackbox.regenerateQr();
  activity.log('config', null, `All QR codes regenerated by ${req.session.name} (reprint them)`);
  res.json({ ok: true });
}));
r.get('/blackbox/monitor', h((req, res) => res.json(blackbox.monitor())));
r.post('/blackbox/round/:action', h((req, res) => {
  const a = oneOf(req.params.action, 'Action', ['start', 'pause', 'resume', 'end', 'reset']);
  ({ start: blackbox.startRound, pause: blackbox.pauseRound, resume: blackbox.resumeRound, end: blackbox.endRound, reset: blackbox.resetRound })[a]();
  res.json({ ok: true, status: settings.get('blackbox').status });
}));
r.post('/blackbox/teams/:id/:action', h((req, res) => {
  const tid = id(req.params.id);
  const a = oneOf(req.params.action, 'Action', ['reset', 'reveal', 'advance', 'finish', 'unlock']);
  if (a === 'reset') blackbox.resetTeam(tid);
  if (a === 'reveal') { blackbox.reveal(tid, 'admin'); }
  if (a === 'advance') blackbox.forceAdvance(tid);
  if (a === 'finish') {
    const m = blackbox.monitor().teams.find((t) => t.teamId === tid);
    if (!m || m.status !== 'active') throw new HttpError(409, 'Team is not active');
    if (m.currentStep < m.totalSteps) throw new HttpError(409, 'Team has not cleared every drop yet');
    blackbox.finish(tid, 'admin');
  }
  if (a === 'unlock') blackbox.clearLockout(tid);
  res.json({ ok: true });
}));
r.get('/blackbox/teams/:id/chat', h((req, res) => {
  const tid = id(req.params.id);
  res.json({ messages: blackbox.chatHistory(tid, 500), submissions: db.all('SELECT * FROM submissions WHERE team_id = ? ORDER BY id DESC', tid) });
}));

// ------------------------------------------------------------------ checkpoints
function cpBody(b) {
  return {
    code_name: str(b.code_name, 'Code name', { min: 1, max: 20 }),
    name: str(b.name, 'Internal location', { min: 2, max: 120 }),
    location_reveal: str(b.location_reveal, 'Reveal text', { min: 5, max: 600 }),
    teaser: str(b.teaser, 'Teaser', { max: 300, required: false }),
    task: str(b.task, 'Task', { max: 600, required: false }),
    unlock_conditions: str(b.unlock_conditions, 'Unlock conditions', { max: 600, required: false }),
    trigger_keywords: str(b.trigger_keywords, 'Trigger keywords', { max: 300, required: false }),
    min_attempts: num(b.min_attempts ?? 2, 'Minimum attempts', { min: 0, max: 50, int: true }),
    pity_attempts: num(b.pity_attempts ?? 0, 'Pity threshold', { min: 0, max: 500, int: true }),
    default_code: str(b.default_code, 'Default code', { min: 3, max: 30 }).toUpperCase(),
    sort: num(b.sort ?? 0, 'Order', { min: 0, max: 999, int: true }),
  };
}
r.get('/checkpoints', h((req, res) => res.json(blackbox.checkpoints())));
r.post('/checkpoints', h((req, res) => {
  if (settings.get('blackbox').status !== 'setup') throw new HttpError(409, 'Add checkpoints before the round starts (reset the round to change the set).');
  const c = cpBody(req.body);
  if (db.get('SELECT id FROM checkpoints WHERE code_name = ?', c.code_name)) throw new HttpError(409, 'Code name already used');
  const k = Object.keys(c);
  const info = db.run(`INSERT INTO checkpoints(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...k.map((x) => c[x]));
  db.fillQrTokens();
  activity.log('config', null, `Checkpoint ${c.code_name} added — regenerate routes!`);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
}));
r.put('/checkpoints/:id', h((req, res) => {
  const cid = id(req.params.id);
  const c = cpBody(req.body);
  if (db.get('SELECT id FROM checkpoints WHERE code_name = ? AND id <> ?', c.code_name, cid)) throw new HttpError(409, 'Code name already used');
  const k = Object.keys(c);
  const x = db.run(`UPDATE checkpoints SET ${k.map((q) => `${q} = ?`).join(', ')} WHERE id = ?`, ...k.map((q) => c[q]), cid);
  if (!x.changes) throw new HttpError(404, 'Checkpoint not found');
  res.json({ ok: true });
}));
r.delete('/checkpoints/:id', h((req, res) => {
  if (settings.get('blackbox').status !== 'setup') throw new HttpError(409, 'Reset the round before removing checkpoints.');
  const cid = id(req.params.id);
  db.run('DELETE FROM checkpoints WHERE id = ?', cid);
  // drop the checkpoint from every route so sequences stay consistent
  for (const f of blackbox.finalRows()) db.run('UPDATE final_teams SET sequence = ? WHERE team_id = ?', JSON.stringify(f.sequence.filter((x) => x !== cid)), f.team_id);
  activity.log('config', null, 'Checkpoint removed — regenerate routes!');
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ characters
function charBody(b) {
  return {
    name: str(b.name, 'Name', { min: 2, max: 60 }), title: str(b.title, 'Title', { max: 80, required: false }),
    avatar: str(b.avatar, 'Avatar', { max: 8, required: false }) || '🕶️', color: color(b.color),
    personality: str(b.personality, 'Personality', { min: 20, max: 2000 }), speech_style: str(b.speech_style, 'Speech style', { max: 400, required: false }),
    greeting: str(b.greeting, 'Greeting', { max: 300, required: false }), resistance: num(b.resistance ?? 3, 'Resistance', { min: 1, max: 5, int: true }),
  };
}
r.get('/characters', h((req, res) => res.json(db.all('SELECT * FROM characters ORDER BY id'))));
r.post('/characters', h((req, res) => {
  const c = charBody(req.body); const k = Object.keys(c);
  const info = db.run(`INSERT INTO characters(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...k.map((x) => c[x]));
  res.status(201).json({ id: Number(info.lastInsertRowid) });
}));
r.put('/characters/:id', h((req, res) => {
  const c = charBody(req.body); const k = Object.keys(c);
  const x = db.run(`UPDATE characters SET ${k.map((q) => `${q} = ?`).join(', ')} WHERE id = ?`, ...k.map((q) => c[q]), id(req.params.id));
  if (!x.changes) throw new HttpError(404, 'Character not found');
  res.json({ ok: true });
}));
r.delete('/characters/:id', h((req, res) => {
  const cid = id(req.params.id);
  if (db.get('SELECT 1 AS x FROM final_teams WHERE character_id = ?', cid)) throw new HttpError(409, 'This character is assigned to a finalist. Reassign first.');
  db.run('DELETE FROM characters WHERE id = ?', cid); res.json({ ok: true });
}));

// ------------------------------------------------------------------ LLM configuration & sandbox
const mask = (k) => (k ? `${'•'.repeat(Math.min(12, Math.max(0, k.length - 4)))}${k.slice(-4)}` : '');
const publicSlot = (x) => ({ ...x, apiKey: undefined, apiKeyMasked: mask(x.apiKey), hasKey: !!x.apiKey });
function llmView() {
  const c = settings.get('llm');
  return {
    config: { ...publicSlot(c), backups: (c.backups || []).map(publicSlot) },
    providers: providers.list(), presets: providers.PRESETS, health: llm.healthReport(c),
  };
}
r.get('/llm', h((req, res) => res.json(llmView())));

// One slot (primary or backup). A blank apiKey keeps the key already saved for that slot.
function slotBody(b, prev = {}) {
  const out = {};
  out.provider = oneOf(b.provider ?? prev.provider, 'API type', Object.keys(providers.PROVIDERS));
  out.preset = b.preset !== undefined ? oneOf(b.preset || 'custom', 'Preset', [...providers.PRESETS.map((x) => x.id), 'mock']) : (prev.preset || '');
  out.model = str(b.model ?? prev.model ?? '', 'Model', { max: 120, required: false });
  out.baseUrl = str(b.baseUrl ?? prev.baseUrl ?? '', 'Base URL', { max: 300, required: false });
  if (out.baseUrl && !/^https?:\/\//i.test(out.baseUrl)) throw new HttpError(400, 'Base URL must start with http:// or https://');
  out.apiKey = b.clearKey ? '' : (b.apiKey ? str(b.apiKey, 'API key', { max: 400 }) : (prev.apiKey || ''));
  return out;
}
r.put('/llm', h((req, res) => {
  const b = req.body; const cur = settings.get('llm'); const patch = {};
  if (b.provider !== undefined) Object.assign(patch, slotBody(b, cur));
  if (b.temperature !== undefined) patch.temperature = num(b.temperature, 'Temperature', { min: 0, max: 2 });
  if (b.maxTokens !== undefined) patch.maxTokens = num(b.maxTokens, 'Max tokens', { min: 32, max: 4000, int: true });
  if (b.timeoutMs !== undefined) patch.timeoutMs = num(b.timeoutMs, 'Timeout', { min: 2000, max: 120000, int: true });
  if (b.fallbackToMock !== undefined) patch.fallbackToMock = bool(b.fallbackToMock);
  if (Array.isArray(b.backups)) {
    if (b.backups.length > 4) throw new HttpError(400, 'At most 4 backup providers');
    const prev = new Map((cur.backups || []).map((x) => [x.id, x]));
    patch.backups = b.backups.map((x) => {
      const old = (x.id && prev.get(x.id)) || {};
      const slot = slotBody(x, old);
      if (slot.provider === 'mock') throw new HttpError(400, 'Backups must be real providers (the mock fallback is a separate switch)');
      return { id: old.id || crypto.randomBytes(4).toString('hex'), enabled: x.enabled === undefined ? true : bool(x.enabled), ...slot };
    });
  }
  settings.update('llm', patch);
  const c = settings.get('llm');
  activity.log('config', null, `AI providers updated: ${c.provider === 'mock' ? 'mock only' : llm.slots(c).map(llm.label).join(' → ') || 'no usable provider (missing key?)'}${c.fallbackToMock ? ' → mock' : ''}`);
  res.json(llmView());
}));
// Connection test for one slot: a tiny in-character call, no game state touched, no mock fallback.
r.post('/llm/ping', h(async (req, res) => {
  const slot = str(req.body.slot, 'Slot', { min: 1, max: 20 });
  const ch = db.get('SELECT * FROM characters ORDER BY id LIMIT 1') || { name: 'Test', personality: 'A terse informant.', resistance: 3 };
  const t0 = Date.now();
  try {
    const out = await llm.npcReply({ character: ch, checkpoint: null, history: [], message: 'Yo, you there? Reply in one short line.', attempts: 1, phase: 'revealed', stepNumber: 1, totalSteps: 5, onlySlot: slot });
    res.json({ ok: true, provider: out.provider, reply: out.text, ms: Date.now() - t0, health: llm.healthReport() });
  } catch (err) {
    res.json({ ok: false, error: err.message, ms: Date.now() - t0, health: llm.healthReport() });
  }
}));
// Lists the models a provider offers with the given (or saved) key, so names never have to be guessed.
r.post('/llm/models', h(async (req, res) => {
  const c = settings.get('llm');
  const saved = req.body.slot === 'primary' ? c : (c.backups || []).find((x) => x.id === req.body.slot) || {};
  const s = slotBody({ ...req.body, apiKey: req.body.apiKey || '' }, saved);
  try { res.json({ models: await llm.listModels(s) }); } catch (err) { throw new HttpError(502, `Could not list models: ${err.message}`); }
}));
r.post('/llm/health/reset', h((req, res) => { llm.resetHealth(); res.json({ health: llm.healthReport() }); }));
r.post('/llm/test', h(async (req, res) => {
  const ch = db.get('SELECT * FROM characters WHERE id = ?', id(req.body.characterId, 'Character'));
  if (!ch) throw new HttpError(404, 'Character not found');
  const cp = req.body.checkpointId ? db.get('SELECT * FROM checkpoints WHERE id = ?', id(req.body.checkpointId, 'Checkpoint')) : null;
  const phase = oneOf(req.body.phase || 'locked', 'Phase', ['locked', 'revealed', 'finished']);
  const history = (Array.isArray(req.body.history) ? req.body.history : []).slice(-20)
    .filter((m) => ['user', 'assistant'].includes(m.role)).map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  const message = str(req.body.message, 'Message', { min: 1, max: 2000 });
  const attempts = history.filter((m) => m.role === 'user').length + 1;
  const t0 = Date.now();
  const out = await llm.npcReply({ character: ch, checkpoint: cp, history, message, attempts, phase, stepNumber: 1, totalSteps: blackbox.checkpoints().length || 5, llmOverride: req.body.useMock ? { provider: 'mock' } : undefined });
  let revealText = null;
  if (cp && phase === 'locked') {
    if (out.reveal && attempts >= cp.min_attempts) revealText = cp.location_reveal;
    else if (cp.pity_attempts > 0 && attempts >= cp.pity_attempts) revealText = `${cp.location_reveal}  (pity rule)`;
  }
  res.json({ reply: out.text, provider: out.provider, reason: out.reason, revealed: !!revealText, revealText, attempts, ms: Date.now() - t0, systemPrompt: out.debug?.system || null });
}));

// ------------------------------------------------------------------ users & resets
r.get('/users', adminOnly, h((req, res) => res.json(db.all('SELECT id, username, role, display_name, created_at FROM users ORDER BY id'))));
r.post('/users', adminOnly, h((req, res) => {
  const username = str(req.body.username, 'Username', { min: 3, max: 40 });
  const password = str(req.body.password, 'Password', { min: 6, max: 200, trim: false });
  const role = oneOf(req.body.role, 'Role', ['admin', 'judge']);
  if (db.get('SELECT id FROM users WHERE username = ?', username)) throw new HttpError(409, 'Username taken');
  db.run('INSERT INTO users(username, password_hash, role, display_name) VALUES(?,?,?,?)', username, hashSecret(password), role, str(req.body.display_name, 'Display name', { max: 60, required: false }) || username);
  res.status(201).json({ ok: true });
}));
r.delete('/users/:id', adminOnly, h((req, res) => {
  const uid = id(req.params.id);
  if (uid === req.session.id) throw new HttpError(400, 'You cannot delete yourself');
  db.run('DELETE FROM users WHERE id = ?', uid); res.json({ ok: true });
}));
r.put('/users/me/password', h((req, res) => {
  const password = str(req.body.password, 'New password', { min: 6, max: 200, trim: false });
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashSecret(password), req.session.id); res.json({ ok: true });
}));

r.post('/reset', adminOnly, h((req, res) => {
  const scope = oneOf(req.body.scope, 'Scope', ['scores', 'blackbox', 'demo']);
  if (req.body.confirm !== 'RESET') throw new HttpError(400, 'Type RESET to confirm');
  if (scope === 'scores') { db.tx(() => { db.run('DELETE FROM score_entries'); db.run('DELETE FROM matches'); }); activity.log('admin', null, 'All Round 1/2 scores cleared'); }
  if (scope === 'blackbox') blackbox.resetRound();
  if (scope === 'demo') {
    db.tx(() => {
      for (const t of ['r2_submissions', 'chat_messages', 'submissions', 'step_log', 'team_codes', 'final_teams', 'score_entries', 'matches', 'teams', 'checkpoints', 'characters', 'activity', 'settings']) db.run(`DELETE FROM ${t}`);
      db.run(`DELETE FROM users WHERE username = 'judge'`);
      require('../db/seed').seed({ demo: true });
    });
    submissions.removeAllFiles();
    activity.log('admin', null, 'Demo data re-seeded');
  }
  events.publish(['admin', 'public'], 'leaderboard', {}); events.publish(['admin', 'public'], 'round', {});
  res.json({ ok: true });
}));

module.exports = r;
