'use strict';
// Round 1 (Mission Mayhem): mini-games, the slot draw with game cards, and what each crew sees.
//
// The draw pairs every active Round 1 crew as Cops vs Robbers (closest squad size, random among equals; with an odd
// number of crews the crew whose absence keeps the pairs most even sits out and HQ pairs it by hand). Pairs fill the
// slots in order: slots 1..slotCount-1 hold `pairsPerSlot` pairs each and the last slot takes every remaining pair.
// Each pair plays EVERY mini-game, in the order on its game card. Card k is the game list rotated by k-1 places
// (card 1: A B C D E, card 2: B C D E A, ...), so the pairs of one slot never play the same game at the same time.
const crypto = require('node:crypto');
const db = require('../db/db');
const settings = require('./settings');
const { HttpError } = require('../lib/http');

const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sizeOf = (t) => { try { return JSON.parse(t.members || '[]').length; } catch { return 0; } };

function games() { return settings.get('round1').games; }
function gameByName(name) { return games().find((g) => g.name.toLowerCase() === String(name || '').toLowerCase()) || null; }

function drawTeams() {
  return db.all(`SELECT id, name, color, members FROM teams WHERE in_round1 = 1 AND status = 'active'`)
    .map((t) => ({ id: t.id, name: t.name, color: t.color, size: sizeOf(t) }));
}

/** Pairs a list sorted by size with its neighbour: the smallest total size gap. Odd count → best crew to sit out. */
function pairUp(teams) {
  const sorted = shuffle([...teams]).sort((a, b) => a.size - b.size); // random among equal sizes
  const cost = (l) => { let c = 0; for (let i = 0; i + 1 < l.length; i += 2) c += Math.abs(l[i].size - l[i + 1].size); return c; };
  let bye = null; let list = sorted;
  if (sorted.length % 2) {
    let best = Infinity; const options = [];
    sorted.forEach((t, i) => {
      const rest = sorted.filter((_, j) => j !== i); const c = cost(rest);
      if (c < best) { best = c; options.length = 0; }
      if (c === best) options.push(i);
    });
    const pick = options[crypto.randomInt(options.length)];
    bye = sorted[pick]; list = sorted.filter((_, j) => j !== pick);
  }
  const pairs = [];
  for (let i = 0; i + 1 < list.length; i += 2) pairs.push(crypto.randomInt(2) ? [list[i], list[i + 1]] : [list[i + 1], list[i]]); // random sides
  return { pairs, bye };
}

/** Game card k (1-based): the mini-games rotated by k-1, i.e. the order that pair plays them in. */
function cardGames(k, list = games()) {
  const n = list.length; if (!n) return [];
  return list.map((_, i) => list[(i + k - 1) % n].name);
}
function cards(list = games()) { return list.map((_, i) => ({ card: i + 1, games: cardGames(i + 1, list) })); }

/** A fresh random draw (nothing is saved). */
function plan() {
  const cfg = settings.get('round1');
  const teams = drawTeams();
  if (teams.length < 2) throw new HttpError(409, 'At least 2 active crews must be entered in Round 1.');
  if (!cfg.games.length) throw new HttpError(409, 'Add the mini-games first.');
  const { pairs, bye } = pairUp(teams);
  const per = Math.max(1, Number(cfg.pairsPerSlot) || cfg.games.length);
  const slotCount = Math.max(1, Math.min(Number(cfg.slotCount) || 1, Math.ceil(pairs.length / per)));
  const slots = Array.from({ length: slotCount }, (_, i) => ({ slot: i + 1, pairs: [] }));
  shuffle(pairs).forEach((p, i) => {
    const s = Math.min(Math.floor(i / per), slotCount - 1); // the last slot takes everything left over
    slots[s].pairs.push({ cop: p[0], robber: p[1] });
  });
  const warnings = [];
  for (const s of slots) {
    s.pairs.forEach((p, i) => { p.card = (i % cfg.games.length) + 1; });
    if (s.pairs.length > cfg.games.length) warnings.push(`Slot ${s.slot} has ${s.pairs.length} pairs but there are only ${cfg.games.length} game cards: some pairs share a card (and play the same game at the same time).`);
  }
  const gaps = pairs.map(([a, b]) => Math.abs(a.size - b.size));
  return {
    slots, bye, cards: cards(cfg.games), warnings,
    stats: { teams: teams.length, pairs: pairs.length, evenPairs: gaps.filter((g) => g === 0).length, maxGap: Math.max(0, ...gaps), pairsPerSlot: per },
  };
}

/** Saves a draw (the one HQ previewed): one match per pair per mini-game, in card order. Replaces unplayed matches of earlier draws. */
function apply(input) {
  const list = games();
  const valid = new Map(drawTeams().map((t) => [t.id, t]));
  const slots = Array.isArray(input?.slots) ? input.slots : [];
  if (!slots.length) throw new HttpError(400, 'Nothing to save. Make a draw first.');
  const seen = new Set(); const rows = []; let pairCount = 0;
  for (const s of slots) {
    const slot = Number(s.slot);
    if (!Number.isInteger(slot) || slot < 1 || slot > 20) throw new HttpError(400, 'Bad slot number');
    for (const p of s.pairs || []) {
      const ids = [Number(p.cop?.id ?? p.cop), Number(p.robber?.id ?? p.robber)];
      for (const tid of ids) {
        if (!valid.has(tid)) throw new HttpError(409, 'A crew in this draw is no longer active in Round 1. Draw again.');
        if (seen.has(tid)) throw new HttpError(400, 'A crew appears twice in the draw.');
        seen.add(tid);
      }
      const card = Number(p.card);
      if (!Number.isInteger(card) || card < 1 || card > list.length) throw new HttpError(400, 'Bad game card number. Draw again.');
      pairCount++;
      cardGames(card, list).forEach((game, i) => rows.push({ slot, card, seq: i + 1, game, cop: ids[0], robber: ids[1] }));
    }
  }
  let replaced = 0;
  db.tx(() => {
    replaced = Number(db.run(`DELETE FROM matches WHERE status = 'scheduled' AND slot IS NOT NULL`).changes);
    const no = (db.get('SELECT MAX(draw_no) AS n FROM matches').n || 0) + 1;
    for (const r of rows) {
      db.run('INSERT INTO matches(game, cop_team_id, robber_team_id, slot, draw_no, card, seq) VALUES(?,?,?,?,?,?,?)', r.game, r.cop, r.robber, r.slot, no, r.card, r.seq);
    }
  });
  settings.update('round1', { calledSlot: null, drawnAt: new Date().toISOString() });
  return { created: rows.length, pairs: pairCount, replaced, sittingOut: [...valid.keys()].filter((tid) => !seen.has(tid)).map((tid) => valid.get(tid).name) };
}

const matchRows = () => db.all(`SELECT m.*, c.name AS cop_name, c.color AS cop_color, c.members AS cop_members,
                                       b.name AS robber_name, b.color AS robber_color, b.members AS robber_members
                                FROM matches m JOIN teams c ON c.id = m.cop_team_id JOIN teams b ON b.id = m.robber_team_id
                                ORDER BY m.slot IS NULL, m.slot, m.card IS NULL, m.card, m.cop_team_id, m.seq, m.id`);

const publicGame = (g) => (g ? { name: g.name, description: g.description, mode: g.mode, unit: g.unit, pointsEach: g.pointsEach } : null);

/** The newest slot draw: its matches are the live slot schedule. Older draws only live on in results. */
function latestDraw() { return db.get('SELECT MAX(draw_no) AS n FROM matches WHERE slot IS NOT NULL').n; }

/** A crew's Round 1 view: its game card (game order, side, rival, results), the slot schedule, the mini-games. Names only. */
function teamView(teamId) {
  const cfg = settings.get('round1');
  const all = matchRows();
  const side = (m) => (m.cop_team_id === teamId ? 'cops' : 'robbers');
  const mine = all.filter((m) => m.cop_team_id === teamId || m.robber_team_id === teamId).map((m) => {
    const s = side(m); const opp = s === 'cops' ? 'robber' : 'cop';
    const result = m.status !== 'done' ? null : m.winner === 'draw' ? 'draw' : m.winner === s ? 'won' : 'lost';
    return {
      id: m.id, slot: m.slot, card: m.card, seq: m.seq, game: m.game, rules: publicGame(gameByName(m.game)), side: s, status: m.status, result,
      points: m.status === 'done' ? (s === 'cops' ? m.cop_points : m.robber_points) : null,
      opponentPoints: m.status === 'done' ? (s === 'cops' ? m.robber_points : m.cop_points) : null,
      opponent: { name: m[`${opp}_name`], color: m[`${opp}_color`], size: sizeOf({ members: m[`${opp}_members`] }) },
      drawNo: m.draw_no,
    };
  });
  const latest = latestDraw();
  const cardRows = mine.filter((m) => m.card && m.drawNo === latest).sort((a, b) => a.seq - b.seq);
  const card = cardRows.length ? {
    no: cardRows[0].card, slot: cardRows[0].slot, side: cardRows[0].side, opponent: cardRows[0].opponent,
    games: cardRows.map((g) => ({ id: g.id, seq: g.seq, game: g.game, rules: g.rules, status: g.status, result: g.result, points: g.points, opponentPoints: g.opponentPoints })),
    total: cardRows.reduce((n, g) => n + (g.points || 0), 0), rivalTotal: cardRows.reduce((n, g) => n + (g.opponentPoints || 0), 0),
    played: cardRows.filter((g) => g.status === 'done').length,
  } : null;
  const slotMap = new Map();
  for (const m of all.filter((x) => x.slot && x.draw_no === latest)) {
    if (!slotMap.has(m.slot)) slotMap.set(m.slot, { slot: m.slot, pairs: new Map() });
    const k = m.card ? `c${m.card}:${m.cop_team_id}:${m.robber_team_id}` : `m${m.id}`;
    const pairs = slotMap.get(m.slot).pairs;
    if (!pairs.has(k)) {
      pairs.set(k, { card: m.card, game: m.card ? null : m.game, cop: { name: m.cop_name, color: m.cop_color }, robber: { name: m.robber_name, color: m.robber_color },
        played: 0, total: 0, mine: m.cop_team_id === teamId || m.robber_team_id === teamId });
    }
    const p = pairs.get(k); p.total++; if (m.status === 'done') p.played++;
  }
  const t = db.get('SELECT members, in_round1 FROM teams WHERE id = ?', teamId);
  return {
    games: cfg.games.map(publicGame), calledSlot: cfg.calledSlot, calledAt: cfg.calledAt, mySize: sizeOf(t || {}), eligible: !!t?.in_round1,
    card, matches: mine.map(({ drawNo: _d, ...m }) => m),
    schedule: [...slotMap.values()].map((s) => ({ slot: s.slot, pairs: [...s.pairs.values()].sort((a, b) => (a.card || 99) - (b.card || 99)) })),
  };
}

module.exports = { latestDraw, games, gameByName, plan, apply, teamView, matchRows, sizeOf, pairUp, cardGames, cards };
