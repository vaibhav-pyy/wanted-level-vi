'use strict';
/**
 * PROJECT BLACKBOX — final-round game engine.
 *
 * Per-team state machine (all transitions happen server-side):
 *
 *   waiting ──start──► step k / LOCKED ──NPC convinced──► step k / REVEALED ──QR scan / code──► step k+1 / LOCKED …
 *                                                                        (last drop scanned) └──► FINISHED (time of the last scan)
 *
 * - After the last drop the crew heads back to the start point (Incubation Center), where HQ announces the winner.
 *   Crews don't see finish positions until HQ ends the round.
 * - RED ALERT (failsafe): if the AI contacts die mid-round (N failed replies in a row) or HQ pulls the switch, every
 *   active crew gets its whole remaining route at once and the round becomes a straight race through the QR check-ins.
 *
 * - Each team has its own route (sequence of checkpoint ids) and its own NPC.
 * - The NPC is only ever told about the team's CURRENT step; locations/codes never leave the server
 *   except the current location, and only after it has been earned.
 * - Codes are checked against the team's current checkpoint only (no skipping), are team-scoped,
 *   and repeated wrong codes trigger a lockout.
 */
const crypto = require('node:crypto');
const db = require('../db/db');
const settings = require('./settings');
const events = require('../lib/events');
const activity = require('../lib/activity');
const { HttpError } = require('../lib/http');
const llm = require('../llm');
const sequencer = require('./sequencer');

const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const parseSeq = (s) => { try { const a = JSON.parse(s); return Array.isArray(a) ? a.map(Number) : []; } catch { return []; } };

// ---------------------------------------------------------------- lookups
function checkpoints() { return db.all('SELECT * FROM checkpoints ORDER BY sort, id'); }
function checkpointMap() { return new Map(checkpoints().map((c) => [c.id, c])); }
/**
 * The NPC's price (task) goes by STEP, not by place: every crew gets the 1st checkpoint's task at its 1st drop, the
 * 2nd's at its 2nd drop… Routes differ, so a task never tells anyone where a drop is (crews can't compare notes).
 * Falls back to the drop's own task when the list is shorter.
 */
function stepTask(step, cp) {
  const list = checkpoints().filter((c) => c.task);
  return list.length ? list[step % list.length].task : (cp?.task || '');
}

function finalRow(teamId) {
  const r = db.get(`SELECT f.*, t.name, t.tag, t.color, t.members FROM final_teams f JOIN teams t ON t.id = f.team_id WHERE f.team_id = ?`, teamId);
  if (r) r.sequence = parseSeq(r.sequence);
  return r;
}
function finalRows() {
  return db.all(`SELECT f.*, t.name, t.tag, t.color FROM final_teams f JOIN teams t ON t.id = f.team_id ORDER BY f.slot`)
    .map((r) => ({ ...r, sequence: parseSeq(r.sequence) }));
}
function character(id) {
  return db.get('SELECT * FROM characters WHERE id = ?', id) || db.get('SELECT * FROM characters ORDER BY id LIMIT 1');
}
function expectedCode(teamId, checkpointId) {
  const tc = db.get('SELECT code FROM team_codes WHERE team_id = ? AND checkpoint_id = ?', teamId, checkpointId);
  if (tc) return tc.code;
  return db.get('SELECT default_code FROM checkpoints WHERE id = ?', checkpointId)?.default_code || '';
}

/** Derived phase for a final_teams row. */
function phaseOf(f) {
  if (f.status === 'finished') return 'finished';
  if (f.status === 'waiting') return 'waiting';
  if (f.current_step >= f.sequence.length) return 'base';
  return f.step_phase; // locked | revealed
}

function ensureStepLog(teamId, step, checkpointId) {
  db.run('INSERT OR IGNORE INTO step_log(team_id, step, checkpoint_id) VALUES(?, ?, ?)', teamId, step, checkpointId ?? null);
}

function pushTeam(teamId, extra = {}) {
  events.publish([`team:${teamId}`], 'progress', { teamId, ...extra });
  events.publish('admin', 'blackbox', { teamId, ...extra });
}

// ---------------------------------------------------------------- participant view (sanitised)
function teamState(teamId) {
  const f = finalRow(teamId);
  const bb = settings.get('blackbox');
  const ev = settings.get('event');
  if (!f) return { finalist: false, roundStatus: bb.status };
  const cps = checkpointMap();
  const logs = new Map(db.all('SELECT * FROM step_log WHERE team_id = ?', teamId).map((l) => [l.step, l]));
  const phase = phaseOf(f);
  const N = f.sequence.length;
  const steps = f.sequence.map((cpId, i) => {
    const l = logs.get(i) || {};
    const status = i < f.current_step || f.status === 'finished' ? 'cleared' : i === f.current_step && f.status === 'active' ? 'current' : 'locked';
    const earned = status === 'cleared' || (status === 'current' && f.step_phase === 'revealed');
    const known = earned || (!!bb.redAlert && f.status !== 'waiting'); // red alert: the whole route leaks
    return {
      index: i, number: i + 1, status,
      revealed: known,
      place: known ? cps.get(cpId)?.name || null : null,
      location: known ? cps.get(cpId)?.location_reveal || null : null, // only ever the team's own route
      revealedAt: l.revealed_at || null, clearedAt: l.cleared_at || null,
    };
  });
  const ch = character(f.character_id);
  const resultsOut = bb.status === 'ended'; // positions stay secret until HQ ends the round and announces the winner
  const rank = resultsOut ? rankings().find((r) => r.teamId === teamId) : null;
  return {
    finalist: true,
    roundStatus: bb.status,
    roundStartedAt: bb.startedAt,
    status: f.status, phase, totalSteps: N,
    currentStep: Math.min(f.current_step, N),
    stars: Math.min(f.current_step, N), // 0..N
    steps,
    checkMode: bb.checkMode === 'code' ? 'code' : 'qr',
    base: { name: ev.startPoint },
    redAlert: bb.redAlert ? { at: bb.redAlert.at } : null,
    resultsOut,
    lockoutUntil: f.lockout_until && new Date(f.lockout_until) > new Date() ? f.lockout_until : null,
    startedAt: f.started_at, finishedAt: f.finished_at, finishRank: resultsOut ? f.finish_rank : null,
    livePosition: rank ? rank.position : null,
    character: ch ? { name: ch.name, title: ch.title, avatar: ch.avatar, color: ch.color } : null,
    price: f.status === 'active' && phase === 'locked' && !bb.redAlert ? stepTask(f.current_step, cps.get(f.sequence[f.current_step])) || null : null,
  };
}

function chatHistory(teamId, limit = 200) {
  return db.all(`SELECT id, step, role, content, meta, created_at FROM chat_messages WHERE team_id = ? ORDER BY id DESC LIMIT ?`, teamId, limit)
    .reverse().map((m) => ({ ...m, meta: JSON.parse(m.meta || '{}') }));
}

function addChat(teamId, step, role, content, meta = {}) {
  const r = db.run('INSERT INTO chat_messages(team_id, step, role, content, meta) VALUES(?, ?, ?, ?, ?)', teamId, step, role, content, JSON.stringify(meta));
  return { id: Number(r.lastInsertRowid), step, role, content, meta, created_at: db.now() };
}

// ---------------------------------------------------------------- chat with the NPC
const inFlight = new Set();

async function chat(teamId, rawMessage) {
  const bb = settings.get('blackbox');
  const message = String(rawMessage || '').trim();
  if (!message) throw new HttpError(400, 'Say something first.');
  if (message.length > bb.maxMessageLength) throw new HttpError(400, `Keep it under ${bb.maxMessageLength} characters.`);

  // "/code XYZ" typed into the chat is treated as a cheat-code submission
  const cmd = message.match(/^\/(code|cheat|scan|qr)\s+(.+)$/i);
  if (cmd) return (/^(scan|qr)$/i.test(cmd[1]) || bb.checkMode !== 'code') ? scan(teamId, cmd[2]) : submitCode(teamId, cmd[2]);

  if (bb.status !== 'live') throw new HttpError(409, bb.status === 'paused' ? 'The round is paused. Hold position.' : 'Project Blackbox is not live yet.');
  const f = finalRow(teamId);
  if (!f) throw new HttpError(403, 'Your crew is not in the final round.');
  if (f.status === 'waiting') throw new HttpError(409, 'Your crew has not been released yet.');
  if (bb.redAlert) throw new HttpError(409, "📡 Your contact's line is dead. The sequence leaked: follow your route and scan each QR.");
  if (inFlight.has(teamId)) throw new HttpError(429, 'Your contact is still typing…');

  inFlight.add(teamId);
  try {
    const phase = phaseOf(f);
    const step = f.current_step;
    const cpId = f.sequence[step];
    const cp = cpId ? db.get('SELECT * FROM checkpoints WHERE id = ?', cpId) : null;
    const ch = character(f.character_id);
    if (!ch) throw new HttpError(500, 'No NPC character configured.');

    const attempts = phase === 'locked' ? f.step_attempts + 1 : f.step_attempts;
    if (phase === 'locked') {
      db.run('UPDATE final_teams SET step_attempts = ? WHERE team_id = ?', attempts, teamId);
      db.run('UPDATE step_log SET messages_used = ? WHERE team_id = ? AND step = ?', attempts, teamId, step);
    }
    const userMsg = addChat(teamId, step, 'user', message);
    const history = db.all(`SELECT role, content FROM chat_messages WHERE team_id = ? AND step = ? AND role IN ('user','assistant') AND id < ?
                            ORDER BY id DESC LIMIT ?`, teamId, step, userMsg.id, bb.chatHistory).reverse();

    let reply;
    try {
      reply = await llm.npcReply({
        character: ch, checkpoint: cp ? { ...cp, task: stepTask(step, cp) } : cp, history, message, attempts, phase,
        stepNumber: Math.min(step + 1, f.sequence.length), totalSteps: f.sequence.length,
      });
    } catch (err) {
      // Only reachable when every provider failed and the mock fallback is switched off.
      activity.log('alert', teamId, `⚠ AI unavailable for ${f.name}: ${String(err.message).slice(0, 160)}`);
      if (aiFailed()) throw new HttpError(409, '🚨 RED ALERT: your contacts have been hijacked. Check your route.');
      throw new HttpError(503, "Your contact isn't picking up. Try again in a moment.");
    }
    if (reply.provider === 'mock' && /^fallback/.test(reply.reason || '')) { // a real AI was configured but every one failed
      if (aiFailed()) return { messages: [userMsg], revealed: false, redAlert: true, state: teamState(teamId) };
    } else if (reply.provider !== 'mock') aiFailures = 0;

    // Re-read: state may have changed while the model was thinking (admin action, etc.)
    const now = finalRow(teamId);
    let revealedBy = null;
    if (phaseOf(now) === 'locked' && now.current_step === step) {
      if (reply.reveal && attempts >= (cp.min_attempts || 0)) revealedBy = reply.provider === 'mock' ? 'mock' : 'llm';
      else if (cp.pity_attempts > 0 && attempts >= cp.pity_attempts) revealedBy = 'pity';
    }
    const out = [addChat(teamId, step, 'assistant', reply.text, { provider: reply.provider })];
    if (revealedBy) out.push(...reveal(teamId, revealedBy, { silent: true }));
    activity.log(revealedBy ? 'reveal' : 'chat', teamId,
      revealedBy ? `${now.name} cracked ${ch.name} on drop ${step + 1} (${revealedBy}, ${attempts} msgs)` : `${now.name} → ${ch.name}: msg #${attempts} on drop ${step + 1}`);
    pushTeam(teamId, { kind: revealedBy ? 'reveal' : 'chat' });
    return { messages: [userMsg, ...out], revealed: !!revealedBy, state: teamState(teamId) };
  } finally {
    inFlight.delete(teamId);
  }
}

/** Unlock the current location for a team (by NPC, pity rule, auto-advance or admin). */
function reveal(teamId, by, { silent = false } = {}) {
  const f = finalRow(teamId);
  if (!f || phaseOf(f) !== 'locked') throw new HttpError(409, 'Nothing to reveal right now.');
  const cp = db.get('SELECT * FROM checkpoints WHERE id = ?', f.sequence[f.current_step]);
  db.tx(() => {
    db.run(`UPDATE final_teams SET step_phase = 'revealed' WHERE team_id = ?`, teamId);
    ensureStepLog(teamId, f.current_step, cp.id);
    db.run('UPDATE step_log SET revealed_at = ?, revealed_by = ? WHERE team_id = ? AND step = ?', db.now(), by, teamId, f.current_step);
  });
  const msg = addChat(teamId, f.current_step, 'system', cp.location_reveal, { type: 'reveal', step: f.current_step + 1, by });
  if (!silent) { activity.log('reveal', teamId, `Drop ${f.current_step + 1} revealed to ${f.name} (${by})`); pushTeam(teamId, { kind: 'reveal' }); }
  return [msg];
}

// ---------------------------------------------------------------- cheat codes
const CORRECT = ['Now THAT\'s the code. Respect.', 'Clean. Code checks out — you\'re moving up.', 'Hah, you actually found it. Next job\'s yours.'];
const WRONG = ['That code\'s garbage. You trying to play me?', 'Wrong. Look closer, rookie.', 'Nope. That\'s not what\'s in the envelope.'];
const FOREIGN = ['Where\'d you get THAT? That\'s not your drop. Don\'t get cute.'];

function submitCode(teamId, rawCode) {
  const bb = settings.get('blackbox');
  if (bb.status !== 'live') throw new HttpError(409, bb.status === 'paused' ? 'The round is paused.' : 'Project Blackbox is not live.');
  const f = finalRow(teamId);
  if (!f) throw new HttpError(403, 'Your crew is not in the final round.');
  if (f.status !== 'active') throw new HttpError(409, f.status === 'finished' ? 'Your crew already finished.' : 'Your crew has not been released yet.');
  const code = normCode(rawCode);
  if (!code || code.length > 40) throw new HttpError(400, 'Enter the cheat code exactly as found.');
  if (f.lockout_until && new Date(f.lockout_until) > new Date()) {
    const secs = Math.ceil((new Date(f.lockout_until) - Date.now()) / 1000);
    throw new HttpError(423, `Cheat console jammed — wait ${secs}s.`);
  }
  const phase = phaseOf(f);
  const step = f.current_step;
  const N = f.sequence.length;
  const cpId = f.sequence[step] ?? null;
  const log = (result, note = '') => db.run('INSERT INTO submissions(team_id, step, checkpoint_id, code_entered, result, note) VALUES(?, ?, ?, ?, ?, ?)',
    teamId, step, cpId, String(rawCode).slice(0, 40), result, note);
  const ch = character(f.character_id);
  const say = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const msgs = [addChat(teamId, step, 'user', `[cheat console] ${String(rawCode).slice(0, 40)}`, { type: 'code' })];

  if (phase === 'locked') {
    log('not_revealed', 'code entered before location was unlocked');
    msgs.push(addChat(teamId, step, 'assistant', 'Easy. You haven\'t even got the envelope for this drop yet. Talk to me first.', { type: 'code-result', ok: false }));
    pushTeam(teamId, { kind: 'code' });
    return { ok: false, result: 'not_revealed', message: 'This drop is still sealed — crack your contact first.', messages: msgs, state: teamState(teamId) };
  }

  const expected = expectedCode(teamId, cpId);

  if (expected && code === normCode(expected)) {
    log('correct');
    return clearStep(teamId, f, msgs, { line: say(CORRECT), via: 'code' });
  }

  // wrong — check whether it belongs to someone/somewhere else (code sharing / skipping attempt)
  const foreign = db.all('SELECT tc.team_id, tc.checkpoint_id, tc.code FROM team_codes tc').find((r) => normCode(r.code) === code)
    || db.all('SELECT id AS checkpoint_id, default_code AS code FROM checkpoints').find((r) => normCode(r.code) === code)
    || db.all('SELECT team_id, finish_code AS code FROM final_teams WHERE finish_code <> \'\'').find((r) => normCode(r.code) === code);
  let note = '';
  if (foreign) {
    const owner = foreign.team_id && foreign.team_id !== teamId ? db.get('SELECT name FROM teams WHERE id = ?', foreign.team_id)?.name : null;
    const cpName = foreign.checkpoint_id ? db.get('SELECT code_name FROM checkpoints WHERE id = ?', foreign.checkpoint_id)?.code_name : 'BASE';
    note = owner ? `code belongs to ${owner} (${cpName})` : `code for a different drop (${cpName})`;
    activity.log('alert', teamId, `⚠ ${f.name} entered a ${owner ? 'foreign' : 'out-of-order'} code: ${note}`);
  }
  const streak = f.wrong_streak + 1;
  let lockout = null;
  if (streak >= bb.wrongCodeLimit) lockout = new Date(Date.now() + bb.lockoutSeconds * 1000).toISOString();
  db.run('UPDATE final_teams SET wrong_streak = ?, lockout_until = ? WHERE team_id = ?', lockout ? 0 : streak, lockout, teamId);
  log(foreign ? 'foreign' : 'wrong', note);
  msgs.push(addChat(teamId, step, 'assistant', say(foreign ? FOREIGN : WRONG), { type: 'code-result', ok: false }));
  pushTeam(teamId, { kind: 'code' });
  return {
    ok: false, result: 'wrong',
    message: lockout ? `Wrong code. Console jammed for ${bb.lockoutSeconds}s.` : `Wrong code. ${bb.wrongCodeLimit - streak} tries before lockout.`,
    lockoutUntil: lockout, messages: msgs, state: teamState(teamId), character: ch?.name,
  };
}

/**
 * Clears the crew's current step (a correct code or a valid QR scan) and advances; at base it finishes the race.
 * `msgs` are chat messages already created for this action; the NPC's reaction and system notes are appended.
 */
function clearStep(teamId, f, msgs, { line, via }) {
  const bb = settings.get('blackbox');
  const step = f.current_step; const N = f.sequence.length;
  const qr = via === 'qr';
  db.tx(() => {
    db.run('UPDATE step_log SET cleared_at = ? WHERE team_id = ? AND step = ?', db.now(), teamId, step);
    db.run('UPDATE final_teams SET wrong_streak = 0, lockout_until = NULL WHERE team_id = ?', teamId);
  });
  msgs.push(addChat(teamId, step, 'assistant', line, { type: 'code-result', ok: true }));
  activity.log('code', teamId, `${f.name} cleared drop ${step + 1}/${N}${qr ? ' (QR)' : ''}`);
  const next = step + 1;
  if (next >= N) { // last drop: the crew's time stops here; the winner is announced back at the start point
    finish(teamId, qr ? 'last QR' : 'last code');
    return { ok: true, result: 'finished', message: `All ${N} drops cleared! Head back to ${settings.get('event').startPoint}.`, messages: msgs, state: teamState(teamId) };
  }
  db.run(`UPDATE final_teams SET current_step = ?, step_phase = 'locked', step_attempts = 0 WHERE team_id = ?`, next, teamId);
  ensureStepLog(teamId, next, f.sequence[next] ?? null);
  if (!bb.jailbreakEveryCheckpoint || bb.redAlert) msgs.push(...reveal(teamId, bb.redAlert ? 'redalert' : 'auto', { silent: true }));
  pushTeam(teamId, { kind: 'code' });
  events.publish('public', 'final', {});
  return { ok: true, result: 'correct', message: `Drop ${step + 1} cleared.`, messages: msgs, state: teamState(teamId) };
}

/** What crews are told once every drop is cleared. */
function returnMessage(N) {
  return `ALL ${N} DROPS CLEARED. Your time is locked in. Head back to ${settings.get('event').startPoint}: the winner is announced there.`;
}

// ---------------------------------------------------------------- RED ALERT failsafe
// Counts AI replies that failed on every configured provider. After `redAlertAfter` in a row (and with autoRedAlert on),
// the red alert fires by itself so the race never stalls on a dead API key.
let aiFailures = 0;
function aiFailed() {
  aiFailures++;
  const bb = settings.get('blackbox');
  if (!bb.redAlert && bb.autoRedAlert && bb.status === 'live' && aiFailures >= (bb.redAlertAfter || 3)) {
    redAlert(`AI contacts down: ${aiFailures} failed replies in a row`, 'auto');
    return true;
  }
  return !!bb.redAlert;
}

const RED_ALERT_TEXT = '🚨 RED ALERT 🚨 Your contacts have been hijacked and the drop sequence has leaked. Every crew has its route now: it\'s a straight race. Hit your drops in this order and scan the QR at each one:';

/** Leaks every active crew's remaining route at once. Idempotent; HQ can only undo it by resetting the round. */
function redAlert(reason, by) {
  const bb = settings.get('blackbox');
  if (bb.redAlert) return false;
  if (!['live', 'paused'].includes(bb.status)) throw new HttpError(409, 'Red alert only works while Project Blackbox is running.');
  settings.update('blackbox', { redAlert: { at: db.now(), reason: String(reason || '').slice(0, 200), by } });
  const cps = checkpointMap();
  for (const f of finalRows()) {
    if (f.status !== 'active') continue;
    if (phaseOf(f) === 'locked') reveal(f.team_id, 'redalert', { silent: true });
    const list = f.sequence.map((id, i) => `${i + 1}. ${cps.get(id)?.name || '?'}${i < f.current_step ? ' ✓' : ''}`).join('\n');
    addChat(f.team_id, f.current_step, 'system', `${RED_ALERT_TEXT}\n${list}\nThen get back to ${settings.get('event').startPoint}.`, { type: 'redalert' });
    pushTeam(f.team_id, { kind: 'redalert' });
  }
  activity.log('alert', null, `🚨 RED ALERT (${by}): ${reason}. Every crew now has its full route.`);
  events.publish(['admin', 'public'], 'redalert', {});
  events.publish(['admin', 'public'], 'round', {});
  return true;
}

// ---------------------------------------------------------------- QR check-in
// Each place has ONE printed QR (same for every crew). It only counts for a crew whose CURRENT drop is that place and
// whose NPC has already handed over the envelope, so a photo of a QR is useless for skipping ahead.
const QR_OK = ['Checked in. Nice work, that drop is yours.', 'Scan confirmed. You were really there. Respect.', 'That\'s the spot. Drop cleared, next job\'s coming.'];

/** The token from a raw scan: a full /play?scan=… URL, or the 8-character code printed under the QR. */
function parseScan(raw) {
  const s = String(raw || '').trim();
  const m = /[?&]scan=([A-Za-z0-9]+)/.exec(s);
  return normCode(m ? m[1] : s).slice(0, 20);
}

function scan(teamId, raw) {
  const bb = settings.get('blackbox');
  if (bb.status !== 'live') throw new HttpError(409, bb.status === 'paused' ? 'The round is paused.' : 'Project Blackbox is not live.');
  const f = finalRow(teamId);
  if (!f) throw new HttpError(403, 'Your crew is not in the final round.');
  if (f.status !== 'active') throw new HttpError(409, f.status === 'finished' ? 'Your crew already finished.' : 'Your crew has not been released yet.');
  if (f.lockout_until && new Date(f.lockout_until) > new Date()) {
    throw new HttpError(423, `Scanner jammed. Wait ${Math.ceil((new Date(f.lockout_until) - Date.now()) / 1000)}s.`);
  }
  const token = parseScan(raw);
  if (token.length < 4) throw new HttpError(400, 'Scan the QR code, or type the code printed under it.');
  db.fillQrTokens();
  const phase = phaseOf(f); const step = f.current_step; const N = f.sequence.length;
  const cpId = f.sequence[step] ?? null;
  const hit = db.get('SELECT id, code_name FROM checkpoints WHERE qr_token = ?', token);
  const log = (result, note = '') => db.run('INSERT INTO submissions(team_id, step, checkpoint_id, code_entered, result, note) VALUES(?, ?, ?, ?, ?, ?)',
    teamId, step, cpId, `QR ${token}`, result, note);
  const say = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const msgs = [addChat(teamId, step, 'user', '📷 Scanned a QR code', { type: 'code', qr: true })];
  const reply = (text, ok, extra = {}) => {
    msgs.push(addChat(teamId, step, 'assistant', text, { type: 'code-result', ok }));
    pushTeam(teamId, { kind: 'code' });
    return { ok, messages: msgs, state: teamState(teamId), ...extra };
  };

  if (hit && hit.id === cpId) {
    if (phase === 'locked') {
      log('not_revealed', 'QR scanned before the envelope was unlocked');
      return reply('You found it before I even told you? Cute. Talk to me first, then scan it.', false, { result: 'not_revealed', message: 'Unlock this drop in the chat first, then scan again.' });
    }
    log('correct', 'QR check-in');
    return clearStep(teamId, f, msgs, { line: say(QR_OK), via: 'qr' });
  }
  if (hit && f.sequence.indexOf(hit.id) > -1 && f.sequence.indexOf(hit.id) < step) {
    return reply('You already cleared that one. Focus on your current drop.', false, { result: 'already', message: 'Already checked in there.' });
  }
  if (hit && bb.redAlert && f.sequence.includes(hit.id)) {
    const n = f.sequence.indexOf(hit.id) + 1;
    return reply(`Not yet. That's drop ${n} on your route. Clear drop ${step + 1} first.`, false, { result: 'out_of_order', message: `That's your drop ${n}. Follow the order: drop ${step + 1} is next.` });
  }
  if (hit) {
    // A real QR, but not where this crew is supposed to be right now (skipping ahead, or a shared photo).
    log('foreign', `QR for ${hit.code_name}, current drop is ${db.get('SELECT code_name FROM checkpoints WHERE id = ?', cpId)?.code_name || '?'}`);
    activity.log('alert', teamId, `⚠ ${f.name} scanned the QR for drop ${hit.code_name} out of order`);
    return reply('Wrong place. That\'s not the drop I sent you to.', false, { result: 'wrong_place', message: 'That QR is not your current drop.' });
  }
  // Unknown code: count towards the lockout, so typed codes can't be brute-forced.
  const streak = f.wrong_streak + 1;
  const lockout = streak >= bb.wrongCodeLimit ? new Date(Date.now() + bb.lockoutSeconds * 1000).toISOString() : null;
  db.run('UPDATE final_teams SET wrong_streak = ?, lockout_until = ? WHERE team_id = ?', lockout ? 0 : streak, lockout, teamId);
  log('wrong', 'unknown QR code');
  return reply('That code means nothing to me. Scan the one posted at the spot.', false, {
    result: 'wrong', lockoutUntil: lockout,
    message: lockout ? `Unknown code. Scanner jammed for ${bb.lockoutSeconds}s.` : `Unknown code. ${bb.wrongCodeLimit - streak} tries before lockout.`,
  });
}

/** Printable QR sheet (admin): one QR per checkpoint. `publicUrl` = the address crews' phones open. */
async function qrSheet(publicUrl) {
  const QR = require('qrcode');
  db.fillQrTokens();
  const root = String(publicUrl || '').replace(/\/+$/, '');
  const item = async (kind, label, place, token) => {
    const url = `${root}/play?scan=${token}`;
    return { kind, label, place, token, url, svg: await QR.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }) };
  };
  const items = [];
  for (const c of checkpoints()) items.push(await item('checkpoint', `Drop ${c.code_name}`, c.name, c.qr_token));
  return items;
}

/** New QR tokens for every place (old printouts stop working). */
function regenerateQr() {
  db.run('UPDATE checkpoints SET qr_token = NULL');
  db.fillQrTokens();
}

function finish(teamId, by) {
  const f = finalRow(teamId);
  if (!f || f.status === 'finished') return;
  const rank = (db.get(`SELECT COUNT(*) AS n FROM final_teams WHERE status = 'finished'`).n || 0) + 1;
  const N = f.sequence.length;
  db.tx(() => {
    db.run(`UPDATE final_teams SET status = 'finished', finished_at = ?, finish_rank = ?, current_step = ? WHERE team_id = ?`, db.now(), rank, N, teamId);
    ensureStepLog(teamId, N, null);
    db.run('UPDATE step_log SET cleared_at = COALESCE(cleared_at, ?) WHERE team_id = ? AND step = ?', db.now(), teamId, N);
  });
  addChat(teamId, N, 'system', returnMessage(N), { type: 'finished' });
  activity.log('finish', teamId, `🏁 ${f.name} FINISHED — position #${rank} (${by})`);
  pushTeam(teamId, { kind: 'finish' });
  events.publish('public', 'final', {});
  const left = db.get(`SELECT COUNT(*) AS n FROM final_teams WHERE status <> 'finished'`).n;
  if (left === 0) activity.log('round', null, '🏁 Every crew has cleared all drops. End the round to show the results on their phones.');
}

// ---------------------------------------------------------------- rankings & monitor
function rankings() {
  const bb = settings.get('blackbox');
  const rows = finalRows();
  const cleared = new Map(db.all('SELECT team_id, MAX(cleared_at) AS last FROM step_log WHERE cleared_at IS NOT NULL GROUP BY team_id').map((r) => [r.team_id, r.last]));
  const start = (r) => r.started_at || bb.startedAt;
  const list = rows.map((r) => {
    const N = r.sequence.length;
    const progress = r.status === 'finished' ? N + 1 : Math.min(r.current_step, N);
    const elapsedMs = start(r) ? (new Date(r.finished_at || Date.now()) - new Date(start(r))) : null;
    return { teamId: r.team_id, name: r.name, tag: r.tag, color: r.color, status: r.status, progress, total: N + 1,
      finishRank: r.finish_rank, finishedAt: r.finished_at, lastClearedAt: cleared.get(r.team_id) || null, elapsedMs };
  });
  list.sort((a, b) => {
    if (a.finishRank && b.finishRank) return a.finishRank - b.finishRank;
    if (a.finishRank) return -1; if (b.finishRank) return 1;
    if (b.progress !== a.progress) return b.progress - a.progress;
    return String(a.lastClearedAt || '9').localeCompare(String(b.lastClearedAt || '9'));
  });
  list.forEach((r, i) => { r.position = i + 1; });
  return list;
}

function monitor() {
  const cps = checkpointMap();
  const rows = finalRows();
  const logs = db.all('SELECT * FROM step_log ORDER BY team_id, step');
  const subs = db.all(`SELECT s.*, t.name AS team_name FROM submissions s JOIN teams t ON t.id = s.team_id ORDER BY s.id DESC LIMIT 80`);
  const teams = rows.map((r) => {
    const N = r.sequence.length;
    const phase = phaseOf(r);
    const target = r.status === 'active' && r.current_step < N ? r.sequence[r.current_step] : null;
    return {
      teamId: r.team_id, name: r.name, tag: r.tag, color: r.color, slot: r.slot, status: r.status, phase,
      currentStep: r.current_step, totalSteps: N, stepAttempts: r.step_attempts, wrongStreak: r.wrong_streak,
      lockoutUntil: r.lockout_until && new Date(r.lockout_until) > new Date() ? r.lockout_until : null,
      startedAt: r.started_at, finishedAt: r.finished_at, finishRank: r.finish_rank,
      characterId: r.character_id, character: character(r.character_id)?.name || '—',
      target: target ? { id: target, code_name: cps.get(target)?.code_name, name: cps.get(target)?.name } : null,
      route: r.sequence.map((id, i) => {
        const l = logs.find((x) => x.team_id === r.team_id && x.step === i) || {};
        return { step: i, checkpointId: id, code_name: cps.get(id)?.code_name || '?', name: cps.get(id)?.name || '?',
          code: expectedCode(r.team_id, id), revealedAt: l.revealed_at, revealedBy: l.revealed_by, clearedAt: l.cleared_at, messages: l.messages_used || 0 };
      }),
    };
  });
  // live collision guard: two active teams currently heading for the same drop
  const byTarget = new Map();
  teams.filter((t) => t.target && t.phase === 'revealed').forEach((t) => byTarget.set(t.target.id, [...(byTarget.get(t.target.id) || []), t.name]));
  const collisions = [...byTarget].filter(([, names]) => names.length > 1).map(([id, names]) => ({ checkpoint: cps.get(id)?.code_name, name: cps.get(id)?.name, teams: names }));
  return { round: settings.get('blackbox'), teams, rankings: rankings(), submissions: subs, collisions };
}

// ---------------------------------------------------------------- admin configuration
function assertEditable() {
  const st = settings.get('blackbox').status;
  if (st === 'live' || st === 'paused') throw new HttpError(409, 'Pause is not enough — end or reset the round before changing finalists or routes.');
}

function setFinalists(teamIds) {
  assertEditable();
  const ids = [...new Set(teamIds.map(Number))];
  if (!ids.length) throw new HttpError(400, 'Pick at least one team.');
  for (const id of ids) if (!db.get('SELECT id FROM teams WHERE id = ?', id)) throw new HttpError(400, `Unknown team ${id}`);
  db.tx(() => {
    db.run(`DELETE FROM final_teams WHERE team_id NOT IN (${ids.map(() => '?').join(',')})`, ...ids);
    db.run('UPDATE teams SET qualified = 0');
    ids.forEach((id, i) => {
      db.run('UPDATE teams SET qualified = 1 WHERE id = ?', id);
      db.run(`INSERT INTO final_teams(team_id, slot) VALUES(?, ?) ON CONFLICT(team_id) DO UPDATE SET slot = excluded.slot`, id, i + 1);
    });
  });
  activity.log('config', null, `Finalists confirmed: ${ids.length} crews`);
  events.publish(['admin', 'public'], 'leaderboard', {});
  return finalRows();
}

function setRoutes(routes, { force = false } = {}) {
  assertEditable();
  const ids = checkpoints().map((c) => c.id);
  const rows = finalRows();
  const seqs = rows.map((r) => (routes[r.team_id] || r.sequence).map(Number));
  const report = sequencer.analyze(seqs, ids);
  if (!report.valid) throw new HttpError(400, `Invalid routes: ${report.errors.map((e) => `${rows[e.team]?.name}: ${e.message}`).join('; ')}`, report);
  if (report.sameStep.length && !force) throw new HttpError(409, 'Two or more crews would be at the same drop at the same step. Save anyway with "force", or fix the routes.', report);
  db.tx(() => rows.forEach((r, i) => db.run('UPDATE final_teams SET sequence = ? WHERE team_id = ?', JSON.stringify(seqs[i]), r.team_id)));
  activity.log('config', null, 'Final-round routes updated');
  return report;
}

function autoRoutes() {
  assertEditable();
  const ids = checkpoints().map((c) => c.id);
  const rows = finalRows();
  if (!rows.length) throw new HttpError(400, 'Confirm the finalists first.');
  const seqs = sequencer.generate(ids, rows.length);
  if (!seqs) throw new HttpError(500, 'Could not generate routes.');
  const routes = Object.fromEntries(rows.map((r, i) => [r.team_id, seqs[i]]));
  return setRoutes(routes, { force: true });
}

function setTeamConfig(teamId, { characterId, finishCode }) {
  const f = finalRow(teamId);
  if (!f) throw new HttpError(404, 'Not a finalist.');
  if (characterId !== undefined) {
    if (!db.get('SELECT id FROM characters WHERE id = ?', characterId)) throw new HttpError(400, 'Unknown character');
    db.run('UPDATE final_teams SET character_id = ? WHERE team_id = ?', characterId, teamId);
  }
  if (finishCode !== undefined) db.run('UPDATE final_teams SET finish_code = ? WHERE team_id = ?', String(finishCode).trim().toUpperCase(), teamId);
}

const WORDS = ['NEON', 'VICE', 'HEIST', 'TURBO', 'PALM', 'GHOST', 'RIOT', 'BLAZE', 'CHROME', 'SUNSET', 'WANTED', 'NITRO', 'COBRA', 'SHADOW', 'VAULT', 'RADAR'];
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode(taken) {
  for (;;) {
    const w = WORDS[crypto.randomInt(WORDS.length)];
    let s = ''; for (let i = 0; i < 3; i++) s += ALPHA[crypto.randomInt(ALPHA.length)];
    const c = `${w}-${s}`;
    if (!taken.has(normCode(c))) { taken.add(normCode(c)); return c; }
  }
}

/** Create per-team codes for every (finalist × checkpoint) and finish codes; keep existing unless overwrite. */
function generateCodes({ overwrite = false } = {}) {
  const taken = new Set([
    ...db.all('SELECT code FROM team_codes').map((r) => normCode(r.code)),
    ...db.all('SELECT default_code AS code FROM checkpoints').map((r) => normCode(r.code)),
    ...db.all('SELECT finish_code AS code FROM final_teams').map((r) => normCode(r.code)),
  ]);
  let n = 0;
  db.tx(() => {
    for (const f of finalRows()) {
      for (const cp of checkpoints()) {
        const has = db.get('SELECT code FROM team_codes WHERE team_id = ? AND checkpoint_id = ?', f.team_id, cp.id);
        if (has && !overwrite) continue;
        db.run('INSERT INTO team_codes(team_id, checkpoint_id, code) VALUES(?, ?, ?) ON CONFLICT(team_id, checkpoint_id) DO UPDATE SET code = excluded.code',
          f.team_id, cp.id, randomCode(taken)); n++;
      }
      if (!f.finish_code || overwrite) { db.run('UPDATE final_teams SET finish_code = ? WHERE team_id = ?', randomCode(taken), f.team_id); n++; }
    }
  });
  activity.log('config', null, `Generated ${n} cheat codes`);
  return n;
}

function codeSheet() {
  const cps = checkpoints();
  return {
    checkpoints: cps.map((c) => ({ id: c.id, code_name: c.code_name, name: c.name, default_code: c.default_code })),
    teams: finalRows().map((f) => ({
      teamId: f.team_id, name: f.name, color: f.color, finishCode: f.finish_code,
      codes: Object.fromEntries(cps.map((c) => [c.id, db.get('SELECT code FROM team_codes WHERE team_id = ? AND checkpoint_id = ?', f.team_id, c.id)?.code || null])),
    })),
  };
}

function setCode(teamId, checkpointId, code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) { db.run('DELETE FROM team_codes WHERE team_id = ? AND checkpoint_id = ?', teamId, checkpointId); return; }
  const clash = db.all('SELECT team_id, checkpoint_id, code FROM team_codes').find((r) => normCode(r.code) === normCode(c) && !(r.team_id === teamId && r.checkpoint_id === checkpointId));
  if (clash) throw new HttpError(409, 'That code is already used by another envelope — codes must be unique.');
  db.run('INSERT INTO team_codes(team_id, checkpoint_id, code) VALUES(?, ?, ?) ON CONFLICT(team_id, checkpoint_id) DO UPDATE SET code = excluded.code', teamId, checkpointId, c);
}

// ---------------------------------------------------------------- round control
function readiness() {
  const issues = [];
  const rows = finalRows();
  const cps = checkpoints();
  if (!rows.length) issues.push('No finalists confirmed.');
  if (cps.length < 1) issues.push('No checkpoints configured.');
  const ids = cps.map((c) => c.id);
  const rep = sequencer.analyze(rows.map((r) => r.sequence), ids);
  if (!rep.valid) issues.push(...rep.errors.map((e) => `${rows[e.team]?.name}: route ${e.message}`));
  rows.forEach((r) => { if (!r.character_id) issues.push(`${r.name}: no NPC character assigned.`); });
  return { ready: issues.length === 0, issues, warnings: rep.sameStep.length ? [`${rep.sameStep.length} same-step collision(s) in routes`] : [] };
}

function startRound() {
  const bb = settings.get('blackbox');
  if (bb.status === 'live') throw new HttpError(409, 'Already live.');
  if (bb.status === 'paused') return resumeRound();
  const r = readiness();
  if (!r.ready) throw new HttpError(409, `Not ready: ${r.issues.join(' ')}`, r);
  const t = db.now();
  db.tx(() => {
    for (const f of finalRows()) {
      if (f.status !== 'waiting') continue;
      db.run(`UPDATE final_teams SET status = 'active', started_at = ?, current_step = 0, step_phase = 'locked', step_attempts = 0, wrong_streak = 0, lockout_until = NULL WHERE team_id = ?`, t, f.team_id);
      ensureStepLog(f.team_id, 0, f.sequence[0]);
      const ch = character(f.character_id);
      addChat(f.team_id, 0, 'assistant', llm.greeting(ch), { type: 'greeting' });
    }
  });
  settings.update('blackbox', { status: 'live', startedAt: bb.startedAt || t });
  settings.update('event', { currentRound: 'round3' });
  activity.log('round', null, '🚨 PROJECT BLACKBOX IS LIVE');
  events.publish(['admin', 'public'], 'round', {});
  finalRows().forEach((f) => pushTeam(f.team_id, { kind: 'start' }));
}
function pauseRound() {
  if (settings.get('blackbox').status !== 'live') throw new HttpError(409, 'Round is not live.');
  settings.update('blackbox', { status: 'paused' });
  activity.log('round', null, '⏸ Project Blackbox paused'); events.publish(['admin', 'public'], 'round', {});
}
function resumeRound() {
  if (settings.get('blackbox').status !== 'paused') throw new HttpError(409, 'Round is not paused.');
  settings.update('blackbox', { status: 'live' });
  activity.log('round', null, '▶ Project Blackbox resumed'); events.publish(['admin', 'public'], 'round', {});
}
function endRound() {
  settings.update('blackbox', { status: 'ended' });
  activity.log('round', null, '■ Project Blackbox ended by admin'); events.publish(['admin', 'public'], 'round', {});
}

function resetTeam(teamId, { keepChat = false } = {}) {
  const f = finalRow(teamId);
  if (!f) throw new HttpError(404, 'Not a finalist.');
  const live = ['live', 'paused'].includes(settings.get('blackbox').status);
  db.tx(() => {
    db.run('DELETE FROM step_log WHERE team_id = ?', teamId);
    db.run('DELETE FROM submissions WHERE team_id = ?', teamId);
    if (!keepChat) db.run('DELETE FROM chat_messages WHERE team_id = ?', teamId);
    db.run(`UPDATE final_teams SET status = ?, current_step = 0, step_phase = 'locked', step_attempts = 0, wrong_streak = 0,
            lockout_until = NULL, started_at = ?, finished_at = NULL, finish_rank = NULL WHERE team_id = ?`,
      live ? 'active' : 'waiting', live ? db.now() : null, teamId);
    if (live) {
      ensureStepLog(teamId, 0, f.sequence[0]);
      addChat(teamId, 0, 'assistant', llm.greeting(character(f.character_id)), { type: 'greeting' });
    }
  });
  activity.log('admin', teamId, `${f.name} progress reset`);
  pushTeam(teamId, { kind: 'reset' });
}

function resetRound() {
  db.tx(() => {
    db.run('DELETE FROM step_log'); db.run('DELETE FROM submissions'); db.run('DELETE FROM chat_messages');
    db.run(`UPDATE final_teams SET status = 'waiting', current_step = 0, step_phase = 'locked', step_attempts = 0, wrong_streak = 0,
            lockout_until = NULL, started_at = NULL, finished_at = NULL, finish_rank = NULL`);
  });
  settings.update('blackbox', { status: 'setup', startedAt: null, redAlert: null });
  aiFailures = 0;
  activity.log('round', null, '↺ Project Blackbox reset to setup');
  events.publish(['admin', 'public'], 'round', {});
  finalRows().forEach((f) => pushTeam(f.team_id, { kind: 'reset' }));
}

/** Admin override: mark the current drop as cleared (e.g. damaged envelope). */
function forceAdvance(teamId) {
  const f = finalRow(teamId);
  if (!f || f.status !== 'active') throw new HttpError(409, 'Team is not active.');
  if (f.current_step >= f.sequence.length) return finish(teamId, 'admin');
  const step = f.current_step;
  const last = step + 1 >= f.sequence.length;
  db.tx(() => {
    ensureStepLog(teamId, step, f.sequence[step]);
    db.run(`UPDATE step_log SET revealed_at = COALESCE(revealed_at, ?), revealed_by = COALESCE(revealed_by, 'admin'), cleared_at = ? WHERE team_id = ? AND step = ?`, db.now(), db.now(), teamId, step);
    if (!last) {
      db.run(`UPDATE final_teams SET current_step = ?, step_phase = 'locked', step_attempts = 0, wrong_streak = 0, lockout_until = NULL WHERE team_id = ?`, step + 1, teamId);
      ensureStepLog(teamId, step + 1, f.sequence[step + 1] ?? null);
    }
  });
  addChat(teamId, step, 'system', `Drop ${step + 1} cleared by HQ.`, { type: 'admin' });
  activity.log('admin', teamId, `HQ advanced ${f.name} past drop ${step + 1}`);
  if (last) return finish(teamId, 'admin');
  if (settings.get('blackbox').redAlert) reveal(teamId, 'redalert', { silent: true });
  pushTeam(teamId, { kind: 'admin' });
}
function clearLockout(teamId) {
  db.run('UPDATE final_teams SET lockout_until = NULL, wrong_streak = 0 WHERE team_id = ?', teamId);
  pushTeam(teamId, { kind: 'admin' });
}

module.exports = { stepTask,
  normCode, teamState, chatHistory, chat, submitCode, scan, parseScan, qrSheet, regenerateQr, reveal, finish, rankings, monitor, redAlert,
  setFinalists, setRoutes, autoRoutes, setTeamConfig, generateCodes, codeSheet, setCode,
  readiness, startRound, pauseRound, resumeRound, endRound, resetTeam, resetRound, forceAdvance, clearLockout,
  finalRows, checkpoints, expectedCode,
};
