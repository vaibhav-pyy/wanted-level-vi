'use strict';
// Crew feedback: a 1-5 star rating and an optional comment for each round (and the event overall).
// One entry per crew per round; a crew can change its own entry. A round opens for feedback once the event has
// reached it (event.currentRound), the final only for finalists. HQ sees averages and downloads everything as CSV.
const db = require('../db/db');
const settings = require('./settings');
const { HttpError } = require('../lib/http');

const ROUNDS = [
  { key: 'round1', label: 'R1 · Mission Mayhem' },
  { key: 'round2', label: 'R2 · Grand Theft Auto' },
  { key: 'round3', label: 'R3 · Project Blackbox' },
  { key: 'event', label: 'The event overall' },
];
const ORDER = ['registration', 'round1', 'round2', 'round3', 'complete'];

/** Rounds this crew can rate right now. */
function openFor(teamId) {
  const cur = ORDER.indexOf(settings.get('event').currentRound);
  const finalist = !!db.get('SELECT 1 AS x FROM final_teams WHERE team_id = ?', teamId);
  return ROUNDS.filter((r) => {
    if (r.key === 'round1') return cur >= 1;
    if (r.key === 'round2') return cur >= 2;
    if (r.key === 'round3') return cur >= 3 && finalist;
    return cur >= 3; // overall: once the qualifying rounds are over
  }).map((r) => r.key);
}

function teamView(teamId) {
  const mine = db.all('SELECT round, rating, comment, updated_at FROM feedback WHERE team_id = ?', teamId);
  return { rounds: ROUNDS, open: openFor(teamId), mine: Object.fromEntries(mine.map((m) => [m.round, { rating: m.rating, comment: m.comment, updatedAt: m.updated_at }])) };
}

function save(teamId, body) {
  const round = String(body?.round || '');
  if (!ROUNDS.some((r) => r.key === round)) throw new HttpError(400, 'Unknown round');
  if (!openFor(teamId).includes(round)) throw new HttpError(409, 'Feedback for this round opens once you have played it.');
  const rating = Number(body?.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, 'Pick 1 to 5 stars.');
  if (body?.comment !== undefined && body.comment !== null && typeof body.comment !== 'string') throw new HttpError(400, 'Comment must be text');
  const comment = String(body?.comment || '').trim().slice(0, 1000);
  db.run(`INSERT INTO feedback(team_id, round, rating, comment) VALUES(?,?,?,?)
          ON CONFLICT(team_id, round) DO UPDATE SET rating = excluded.rating, comment = excluded.comment,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, teamId, round, rating, comment);
  return teamView(teamId);
}

function rows() {
  return db.all(`SELECT f.id, f.round, f.rating, f.comment, f.created_at, f.updated_at, t.id AS team_id, t.name AS team_name, t.pass_id, t.color
                 FROM feedback f JOIN teams t ON t.id = f.team_id ORDER BY f.updated_at DESC`);
}

function summary() {
  const all = rows();
  return {
    rounds: ROUNDS.map((r) => {
      const list = all.filter((x) => x.round === r.key);
      const dist = [1, 2, 3, 4, 5].map((s) => list.filter((x) => x.rating === s).length);
      return { ...r, count: list.length, average: list.length ? list.reduce((n, x) => n + x.rating, 0) / list.length : null, dist };
    }),
    total: all.length,
    crews: db.get('SELECT COUNT(DISTINCT team_id) AS n FROM feedback').n,
    latest: all.slice(0, 40),
  };
}

const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // no spreadsheet formulas from crew text
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function csv() {
  const label = Object.fromEntries(ROUNDS.map((r) => [r.key, r.label]));
  const head = ['Crew', 'Pass ID', 'Round', 'Rating (1-5)', 'Comment', 'Submitted at', 'Last changed at'];
  const lines = rows().sort((a, b) => a.team_name.localeCompare(b.team_name) || ROUNDS.findIndex((r) => r.key === a.round) - ROUNDS.findIndex((r) => r.key === b.round))
    .map((x) => [x.team_name, x.pass_id || '', label[x.round] || x.round, x.rating, x.comment, x.created_at, x.updated_at].map(cell).join(','));
  return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`; // BOM so Excel reads emoji/UTF-8 correctly
}

module.exports = { ROUNDS, openFor, teamView, save, summary, csv, rows };
