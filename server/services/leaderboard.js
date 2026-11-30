'use strict';
// Overall leaderboard: Round 1 + Round 2 combined, ranked, with projected qualifiers.
const db = require('../db/db');
const settings = require('./settings');

function round2(n) { return Math.round(n * 100) / 100; }

function compute() {
  const s = settings.get('scoring');
  const teams = db.all('SELECT id, name, tag, color, status, qualified FROM teams ORDER BY id');
  const r1 = new Map(db.all(
    'SELECT team_id, SUM(points) AS pts, COUNT(*) AS n FROM score_entries WHERE round = 1 GROUP BY team_id',
  ).map((r) => [r.team_id, r]));
  const r2 = new Map(db.all(
    'SELECT team_id, SUM(points) AS pts, AVG(points) AS avg, COUNT(*) AS n FROM score_entries WHERE round = 2 GROUP BY team_id',
  ).map((r) => [r.team_id, r]));

  const rows = teams.map((t) => {
    const a = r1.get(t.id); const b = r2.get(t.id);
    const r1Score = a ? a.pts : 0;
    const r2Score = b ? (s.r2Aggregate === 'sum' ? b.pts : b.avg) : 0;
    return {
      teamId: t.id, name: t.name, tag: t.tag, color: t.color,
      disqualified: t.status === 'disqualified', qualified: !!t.qualified,
      r1: round2(r1Score), r2: round2(r2Score),
      r1Entries: a ? a.n : 0, r2Judges: b ? b.n : 0,
      total: round2(r1Score * s.r1Weight + r2Score * s.r2Weight),
    };
  });

  rows.sort((x, y) => (x.disqualified - y.disqualified) || (y.total - x.total) || (y.r2 - x.r2)
    || (y.r1 - x.r1) || x.name.localeCompare(y.name));

  // competition ranking (1,2,2,4) among eligible teams
  let rank = 0; let prev = null;
  rows.forEach((r, i) => {
    if (r.disqualified) { r.rank = null; return; }
    if (prev === null || r.total !== prev) rank = i + 1;
    r.rank = rank; prev = r.total;
  });
  const eligible = rows.filter((r) => !r.disqualified);
  const cutoff = eligible[s.qualifyCount - 1];
  eligible.forEach((r, i) => { r.projectedQualifier = i < s.qualifyCount; });
  // flag a tie on the qualification boundary so organisers can decide
  const tieAtCutoff = !!cutoff && eligible.filter((r) => r.total === cutoff.total).length > 1
    && eligible.some((r, i) => i >= s.qualifyCount && r.total === cutoff.total);

  return { rows, qualifyCount: s.qualifyCount, tieAtCutoff, weights: { r1: s.r1Weight, r2: s.r2Weight } };
}

/** Public-safe version (what participants see). */
function publicView() {
  const { rows, qualifyCount } = compute();
  return {
    qualifyCount,
    rows: rows.filter((r) => !r.disqualified).map(({ teamId, name, tag, color, r1, r2, total, rank, projectedQualifier, qualified }) =>
      ({ teamId, name, tag, color, r1, r2, total, rank, projectedQualifier, qualified })),
  };
}

module.exports = { compute, publicView };
