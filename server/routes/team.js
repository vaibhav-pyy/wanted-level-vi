'use strict';
// Participant API. Everything here is scoped to req.session.id (the signed-in crew) and returns only
// sanitised data: no routes, no unearned locations, no codes, no other crews' progress details.
const express = require('express');
const db = require('../db/db');
const { h, HttpError } = require('../lib/http');
const { requireRole, rateLimit } = require('../lib/auth');
const settings = require('../services/settings');
const leaderboard = require('../services/leaderboard');
const blackbox = require('../services/blackbox');
const submissions = require('../services/submissions');
const r2judge = require('../services/r2judge');
const round1 = require('../services/round1');
const feedback = require('../services/feedback');
const events = require('../lib/events');
const activity = require('../lib/activity');

const r = express.Router();
r.use(requireRole('team'));

/**
 * Re-checks the crew on every request, so a crew that is deleted or disqualified after signing in
 * loses access straight away instead of keeping a valid session cookie until it expires.
 */
function activeCrew(req, _res, next) {
  if (req.session?.role !== 'team') return next();
  const t = db.get('SELECT status FROM teams WHERE id = ?', req.session.id);
  if (!t) return next(new HttpError(401, 'Crew not found — sign in again.'));
  if (t.status === 'disqualified') return next(new HttpError(403, 'This crew has been disqualified. Contact the organisers.'));
  next();
}
r.use(activeCrew);

const teamKey = (req) => `team:${req.session.id}`;
// Per-crew chat limit; the limit is read live from settings so admins can tune it mid-event.
const chatGate = (() => {
  const hits = new Map();
  return (req, _res, next) => {
    const k = teamKey(req); const t = Date.now(); const max = settings.get('blackbox').chatPerMinute;
    let x = hits.get(k); if (!x || x.reset < t) { x = { n: 0, reset: t + 60_000 }; hits.set(k, x); }
    if (++x.n > max) return next(new HttpError(429, 'Your contact is ignoring you — too many texts. Wait a bit.'));
    next();
  };
})();
const codeGate = rateLimit({ windowMs: 60_000, max: 20, key: teamKey, message: 'Slow down on the cheat console.' });

function me(teamId) {
  const t = db.get('SELECT id, name, tag, color, members, status, qualified, in_round1, in_round2 FROM teams WHERE id = ?', teamId);
  if (!t) throw new HttpError(401, 'Crew not found — sign in again.');
  return { ...t, members: JSON.parse(t.members || '[]'), qualified: !!t.qualified };
}

r.get('/me', h((req, res) => {
  const team = me(req.session.id);
  const board = leaderboard.publicView();
  const pos = board.rows.find((x) => x.teamId === team.id);
  const ev = settings.get('event');
  const bb = settings.get('blackbox');
  res.json({
    team,
    event: { name: ev.name, organizer: ev.organizer, date: ev.date, venue: ev.venue, currentRound: ev.currentRound, startPoint: ev.startPoint, contacts: ev.contacts },
    standing: pos ? { rank: pos.rank, total: pos.total, r1: pos.r1, r2: pos.r2, of: board.rows.length, projectedQualifier: pos.projectedQualifier } : null,
    qualifyCount: board.qualifyCount,
    blackbox: { status: bb.status, finalist: !!db.get('SELECT 1 AS x FROM final_teams WHERE team_id = ?', team.id) },
  });
}));

r.get('/leaderboard', h((req, res) => res.json(leaderboard.publicView())));

r.get('/blackbox', h((req, res) => {
  const state = blackbox.teamState(req.session.id);
  res.json({ state, messages: state.finalist ? blackbox.chatHistory(req.session.id) : [], rankings: publicRankings() });
}));

r.post('/blackbox/chat', chatGate, h(async (req, res) => {
  res.json(await blackbox.chat(req.session.id, req.body.message));
}));

r.post('/blackbox/code', codeGate, h((req, res) => {
  res.json(blackbox.submitCode(req.session.id, req.body.code));
}));
// QR check-in: body {code} = the scanned URL or the code printed under the QR.
r.post('/blackbox/scan', codeGate, h((req, res) => {
  res.json(blackbox.scan(req.session.id, req.body.code));
}));

// ---------------------------------------------------------------- Round 1: slot, game and opponent
// Only crew names, colours and squad sizes of opponents — never members' details.
r.get('/round1', h((req, res) => res.json(round1.teamView(req.session.id))));

// ---------------------------------------------------------------- Round 2: character submission
// Only this crew's own submission is ever returned; HQ review notes stay server-side.
// The theme stays on the server until HQ reveals it, so it can't be read early from the page or the API.
// Other crews' work only becomes visible (top crews only) once the AI scores are in.
function round2Brief(teamId) {
  const c = settings.get('round2');
  const phase = submissions.phase(c);
  const sub = submissions.teamView(teamId);
  const results = r2judge.results(teamId);
  const open = phase !== 'hidden' && phase !== 'ended' && !!c.submissionsOpen;
  // editing → (submit / time's up) → judging → scored
  const judging = results?.mine ? 'scored' : sub?.submittedAt || (sub && !open && phase !== 'hidden') ? 'judging' : 'editing';
  return {
    phase, theme: phase === 'hidden' ? null : c.theme, brief: c.brief, deadline: c.deadline,
    timer: { startedAt: phase === 'hidden' ? null : c.startedAt, endsAt: phase === 'hidden' ? null : c.endsAt, serverNow: new Date().toISOString() },
    submissionsOpen: open, maxFileMB: c.maxFileMB, extensions: submissions.EXTENSIONS, tools: c.tools,
    submission: sub, judging, results,
  };
}
const r2Changed = (teamId, msg) => {
  activity.log('r2', teamId, msg);
  events.publish('admin', 'round2', { teamId });
  events.publish(`team:${teamId}`, 'round2', {});
};
const uploadGate = rateLimit({ windowMs: 60_000, max: 10, key: teamKey, message: 'Too many uploads — wait a minute.' });
const KIND = /^(image|video)$/;

r.get('/round2', h((req, res) => {
  const t = db.get('SELECT in_round2 FROM teams WHERE id = ?', req.session.id);
  res.json({ ...round2Brief(req.session.id), eligible: !!t?.in_round2 });
}));
r.put('/round2/submission', h((req, res) => {
  const sub = submissions.saveDetails(req.session.id, req.body);
  r2Changed(req.session.id, `R2 character saved by ${req.session.name}: “${sub.title}”`);
  res.json({ submission: sub });
}));
// Raw upload: body is the file bytes (Content-Type application/octet-stream), name in X-File-Name.
// The size cap is read live from settings; the state check runs before any bytes are buffered.
r.post('/round2/file/:kind', uploadGate, (req, _res, next) => {
  if (!KIND.test(req.params.kind)) return next(new HttpError(404, 'Unknown file slot'));
  try { submissions.assertCanSubmit(req.session.id); } catch (e) { return next(e); }
  express.raw({ type: 'application/octet-stream', limit: `${settings.get('round2').maxFileMB}mb` })(req, _res, next);
}, h((req, res) => {
  let name = '';
  try { name = decodeURIComponent(String(req.get('X-File-Name') || '')); } catch { name = ''; }
  const sub = submissions.storeFile(req.session.id, req.params.kind, name, req.body);
  const f = sub[req.params.kind];
  r2Changed(req.session.id, `R2 ${req.params.kind} uploaded by ${req.session.name}: ${f.name} (${Math.round(f.size / 1024)} KB)`);
  res.json({ submission: sub });
}));
r.delete('/round2/file/:kind', h((req, res) => {
  const sub = submissions.removeFile(req.session.id, req.params.kind);
  r2Changed(req.session.id, `R2 ${req.params.kind} removed by ${req.session.name}`);
  res.json({ submission: sub });
}));
r.get('/round2/file/:kind', h((req, res) => submissions.send(res, submissions.fileFor(req.session.id, req.params.kind), { inline: req.query.inline === '1' })));
r.post('/round2/submit', h((req, res) => {
  const sub = submissions.finalize(req.session.id);
  r2Changed(req.session.id, `R2 character “${sub.title}” submitted for AI judging by ${req.session.name}`);
  res.json({ submission: sub });
}));
// The top crews' pictures and videos, for the showcase. Only after scores are in, only for the top crews.
r.get('/round2/showcase/:teamId/:kind', h((req, res) => {
  const tid = Number(req.params.teamId);
  if (!KIND.test(req.params.kind) || !r2judge.showcaseIds().has(tid)) throw new HttpError(404, 'Not available');
  submissions.send(res, submissions.fileFor(tid, req.params.kind), { inline: true });
}));

// Only names + star count — never routes, locations or codes.
// While the round runs crews only see how many drops each crew has cleared (no finish order, no times):
// the winner is announced at the start point, and positions appear once HQ ends the round.
function publicRankings() {
  const ended = require('../services/settings').get('blackbox').status === 'ended';
  const list = blackbox.rankings().map(({ teamId, name, tag, color, status, progress, total, position, finishRank }) =>
    ({ teamId, name, tag, color, status, progress, total, position: ended ? position : null, finishRank: ended ? finishRank : null }));
  return ended ? list : list.sort((a, b) => b.progress - a.progress || a.name.localeCompare(b.name));
}
r.get('/blackbox/rankings', h((req, res) => res.json(publicRankings())));

// Feedback: 1-5 stars + comment per round, once the crew has reached that round.
r.get('/feedback', h((req, res) => res.json(feedback.teamView(req.session.id))));
r.put('/feedback', h((req, res) => {
  const out = feedback.save(req.session.id, req.body);
  events.publish(['admin'], 'feedback', {});
  res.json(out);
}));

module.exports = r;
module.exports.activeCrew = activeCrew;
