'use strict';
/**
 * Route sequencer for Project Blackbox.
 *
 * Goal: give every finalist a different checkpoint order such that
 *   1. at any step index, no two teams are sent to the same checkpoint   (Latin-rectangle property)
 *   2. as few ordered legs (A→B) as possible are shared between teams    (teams don't trail each other)
 *   3. a team never arrives where another team was one step earlier      (soft "tailing" penalty)
 * With 5 checkpoints a perfect row-complete square is mathematically impossible, so we search
 * many random Latin rectangles and keep the lowest-penalty one.
 */

function shuffle(a, rnd = Math.random) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Build one random Latin rectangle (rows=teams, cols=checkpoints) via randomized DFS. */
function randomRectangle(ids, rows, rnd) {
  const n = ids.length;
  const cap = Math.ceil(rows / n); // max teams per (step, checkpoint) — 1 when rows <= n
  const colUse = Array.from({ length: n }, () => new Map());
  const result = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    const used = new Set();
    const dfs = (c) => {
      if (c === n) return true;
      for (const cp of shuffle([...ids], rnd)) {
        if (used.has(cp) || (colUse[c].get(cp) || 0) >= cap) continue;
        used.add(cp); row.push(cp);
        if (dfs(c + 1)) return true;
        used.delete(cp); row.pop();
      }
      return false;
    };
    if (!dfs(0)) return null;
    row.forEach((cp, c) => colUse[c].set(cp, (colUse[c].get(cp) || 0) + 1));
    result.push(row);
  }
  return result;
}

/** Inspect a set of sequences and report every conflict. */
function analyze(sequences, ids = null) {
  const report = { valid: true, errors: [], sameStep: [], sharedLegs: [], tailing: 0, penalty: 0 };
  const seqs = sequences.map((s) => s || []);
  const universe = ids || [...new Set(seqs.flat())];
  seqs.forEach((s, i) => {
    const set = new Set(s);
    if (s.length !== universe.length || set.size !== s.length || !s.every((x) => universe.includes(x))) {
      report.valid = false;
      report.errors.push({ team: i, message: 'must visit every checkpoint exactly once' });
    }
  });
  const keys = seqs.map((s) => s.join('>'));
  keys.forEach((k, i) => {
    const j = keys.indexOf(k);
    if (j !== i && k) { report.valid = false; report.errors.push({ team: i, message: `identical to route #${j + 1}` }); }
  });
  const steps = Math.max(0, ...seqs.map((s) => s.length));
  for (let c = 0; c < steps; c++) {
    const at = new Map();
    seqs.forEach((s, i) => { if (s[c] != null) at.set(s[c], [...(at.get(s[c]) || []), i]); });
    for (const [cp, teams] of at) if (teams.length > 1) report.sameStep.push({ step: c, checkpoint: cp, teams });
  }
  const legs = new Map();
  seqs.forEach((s, i) => {
    for (let c = 0; c + 1 < s.length; c++) {
      const k = `${s[c]}>${s[c + 1]}`;
      legs.set(k, [...(legs.get(k) || []), i]);
    }
  });
  for (const [k, teams] of legs) if (teams.length > 1) {
    const [from, to] = k.split('>').map(Number);
    report.sharedLegs.push({ from, to, teams });
  }
  // tailing: team B reaches X at step c+1 right after team A was at X at step c
  for (let c = 0; c + 1 < steps; c++) {
    seqs.forEach((a, i) => seqs.forEach((b, j) => { if (i !== j && a[c] != null && a[c] === b[c + 1]) report.tailing++; }));
  }
  report.penalty = report.sameStep.length * 100
    + report.sharedLegs.reduce((t, l) => t + (l.teams.length - 1) * 10, 0)
    + report.tailing;
  return report;
}

/** Generate the best set of routes we can find. */
function generate(checkpointIds, teamCount, { tries = 2500, seed } = {}) {
  if (!checkpointIds.length) throw new Error('Configure checkpoints first');
  if (teamCount < 1) return [];
  let rnd = Math.random;
  if (seed != null) { let s = seed >>> 0 || 1; rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  let best = null; let bestScore = Infinity;
  for (let t = 0; t < tries && bestScore > 0; t++) {
    const rect = randomRectangle(checkpointIds, teamCount, rnd);
    if (!rect) continue;
    const score = analyze(rect, checkpointIds).penalty;
    if (score < bestScore) { best = rect; bestScore = score; }
  }
  return best;
}

module.exports = { generate, analyze };
