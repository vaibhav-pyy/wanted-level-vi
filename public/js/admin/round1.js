import { api, html, mount, $, $$, crew, fail, toast, confirmBox, modal, formData, debounce, fmtPts, fmtTime } from '../core.js';
import { teamOptions } from './common.js';

let root; let d; let ctxRef; let preview = null;

async function load() { d = await api.get('/api/admin/round1'); draw(); }

const isAdmin = () => ctxRef.session.role === 'admin';
const gameOf = (name) => d.round1.games.find((g) => g.name.toLowerCase() === String(name).toLowerCase());
const size = (n) => html`<span class="sq" title="squad size">${n}👤</span>`;

function matchCard(m) {
  const done = m.status === 'done';
  const g = gameOf(m.game);
  const count = g?.mode === 'count';
  return html`<div class="match ${m.winner === 'cops' ? 'win-c' : m.winner === 'robbers' ? 'win-r' : ''}">
    <div class="side-c"><span class="role c">🚓 Cops</span><b>${crew(m.cop_name, m.cop_color)}</b>${size(m.cop_size)}${done ? html`<span class="dim">+${fmtPts(m.cop_points)}</span>` : ''}</div>
    <div class="vs">VS</div>
    <div class="side-r"><span class="role r">Robbers 💰</span><b>${crew(m.robber_name, m.robber_color)}</b>${size(m.robber_size)}${done ? html`<span class="dim">+${fmtPts(m.robber_points)}</span>` : ''}</div>
    <div class="match-foot"><span class="badge ${done ? 'ok' : 'gold'}">${m.slot ? `Slot ${m.slot} · ` : ''}${m.game} · ${done ? (m.winner === 'draw' ? 'draw' : `${m.winner} win`) : 'pending'}</span>
      <div class="actions">
        ${count ? html`<button class="btn sm gold" data-count="${m.id}">${done ? 'Edit' : 'Enter'} ${g.unit}s</button>`
    : html`<button class="btn sm" data-res="cops" data-id="${m.id}">Cops win</button>
        <button class="btn sm" data-res="robbers" data-id="${m.id}">Robbers win</button>
        <button class="btn ghost sm" data-res="draw" data-id="${m.id}">Draw</button>`}
        <button class="btn ghost sm" data-custom="${m.id}" title="Custom points">±</button>
        <button class="btn danger sm" data-delm="${m.id}" aria-label="Delete match">✕</button>
      </div></div>
  </div>`;
}

const cardBadge = (k) => html`<span class="gcard-n c${((k - 1) % 5) + 1}">CARD ${k}</span>`;

function cardsLegend(cards) {
  return html`<details class="cards-legend"><summary>Game cards: the order each pair plays the mini-games in</summary>
    <div class="gcard-grid">${cards.map((c) => html`<div class="gcard c${((c.card - 1) % 5) + 1}"><div class="gcard-h">CARD ${c.card}</div>
      <ol>${c.games.map((g) => html`<li>${g}</li>`)}</ol></div>`)}</div>
    <p class="dim" style="margin:6px 0 0">Within a slot every pair holds a different card, so at each turn the pairs are all on different games.</p></details>`;
}

function previewPanel() {
  const p = preview;
  return html`<div class="draw-preview">
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <span class="badge info">${p.stats.teams} crews → ${p.stats.pairs} pairs over ${p.slots.length} slots (${p.slots.map((s) => s.pairs.length).join(' + ')} pairs)</span>
      <span class="badge ${p.stats.maxGap ? 'gold' : 'ok'}">${p.stats.evenPairs}/${p.stats.pairs} pairs with equal squad size${p.stats.maxGap ? ` · biggest gap ${p.stats.maxGap}` : ''}</span>
      ${p.bye ? html`<span class="badge bad">${p.bye.name} sits out (odd number of crews): pair them by hand below</span>` : ''}
    </div>
    ${(p.warnings || []).map((w) => html`<p class="warn" style="margin:0 0 8px">⚠ ${w}</p>`)}
    ${cardsLegend(p.cards || d.cards)}
    <div class="slot-grid">${p.slots.map((s) => html`<div class="slot-card">
      <div class="slot-head"><span class="slot-n">SLOT ${s.slot}</span><b>${s.pairs.length} pairs</b><span class="dim">${s.pairs.length * 2} crews</span></div>
      ${s.pairs.map((x) => html`<div class="pair">${cardBadge(x.card)}<span>🚓 ${crew(x.cop.name, x.cop.color)} ${size(x.cop.size)}</span><span class="vs-s">vs</span>
        <span>💰 ${crew(x.robber.name, x.robber.color)} ${size(x.robber.size)}</span>${x.cop.size !== x.robber.size ? html`<span class="badge gold">±${Math.abs(x.cop.size - x.robber.size)}</span>` : ''}</div>`)}
    </div>`)}</div>
    <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn ghost" id="drawCancel">Cancel</button>
      <button class="btn" id="drawAgain">↻ Draw again</button>
      <button class="btn gold" id="drawSave">✓ Lock in this draw</button>
    </div>
  </div>`;
}

/** One game on a pair's card: result controls in a compact row. */
function cardGameRow(m) {
  const done = m.status === 'done';
  const g = gameOf(m.game);
  const count = g?.mode === 'count';
  return html`<div class="cg-row ${done ? 'done' : ''}">
    <span class="cg-n">${m.seq}</span><b class="cg-game" title="${g?.description || ''}">${m.game}</b>
    <span class="cg-res">${done ? html`<span class="badge ${m.winner === 'draw' ? 'gold' : 'ok'}">${m.winner === 'draw' ? 'draw' : m.winner === 'cops' ? '🚓 won' : '💰 won'}</span>
      <span class="mono">${fmtPts(m.cop_points)}–${fmtPts(m.robber_points)}</span>` : html`<span class="dim">pending</span>`}</span>
    <span class="cg-act">${count ? html`<button class="btn sm gold" data-count="${m.id}">${done ? 'Edit' : 'Enter'} ${g.unit}s</button>`
    : html`<button class="btn sm" data-res="cops" data-id="${m.id}" title="Cops win">🚓 win</button><button class="btn sm" data-res="robbers" data-id="${m.id}" title="Robbers win">💰 win</button><button class="btn ghost sm" data-res="draw" data-id="${m.id}">Draw</button>`}
      <button class="btn ghost sm" data-custom="${m.id}" title="Custom points">±</button></span>
  </div>`;
}

function pairCard(list) {
  const m0 = list[0];
  const cop = list.reduce((n, m) => n + (m.status === 'done' ? m.cop_points : 0), 0);
  const rob = list.reduce((n, m) => n + (m.status === 'done' ? m.robber_points : 0), 0);
  const played = list.filter((m) => m.status === 'done').length;
  return html`<div class="pair-card c${((m0.card - 1) % 5) + 1}" data-crews="${`${m0.cop_name} ${m0.robber_name}`.toLowerCase()}">
    <div class="pc-head">${cardBadge(m0.card)}
      <span class="pc-crew">🚓 ${crew(m0.cop_name, m0.cop_color)} ${size(m0.cop_size)} <b class="gold">${fmtPts(cop)}</b></span>
      <span class="vs-s">vs</span>
      <span class="pc-crew">💰 ${crew(m0.robber_name, m0.robber_color)} ${size(m0.robber_size)} <b class="gold">${fmtPts(rob)}</b></span>
      <span class="badge ${played === list.length ? 'ok' : ''}">${played}/${list.length}</span></div>
    ${list.map(cardGameRow)}
  </div>`;
}

function slotBoard() {
  const bySlot = new Map();
  for (const m of d.matches.filter((x) => x.slot && x.draw_no === d.latestDraw)) { if (!bySlot.has(m.slot)) bySlot.set(m.slot, []); bySlot.get(m.slot).push(m); }
  if (!bySlot.size) return html`<div class="empty">No draw yet. Press <b>Draw slots & pairs</b>: ${d.round1.slotCount - 1} slots of ${d.round1.pairsPerSlot} pairs, the rest in slot ${d.round1.slotCount}. Every pair plays all ${d.round1.games.length} mini-games in its card's order.</div>`;
  const called = d.round1.calledSlot;
  return html`${called ? html`<div class="called-bar">📣 <b>Slot ${called}</b> is called up${d.round1.calledAt ? ` since ${fmtTime(d.round1.calledAt)}` : ''}: those crews see an alert on their phones. <button class="btn ghost sm" data-call="">Clear</button></div>` : ''}
    ${cardsLegend(d.cards)}
    <input class="input" data-rowfilter=".pair-card, .match" placeholder="🔍 Find a crew in the draw…" aria-label="Find a crew in the draw" style="margin:10px 0">
    <div class="stack" style="gap:14px">${[...bySlot.entries()].map(([slot, list]) => {
    const left = list.filter((m) => m.status !== 'done').length;
    const pairs = new Map();
    for (const m of list) { const k = m.card ? `${m.card}:${m.cop_team_id}:${m.robber_team_id}` : `m${m.id}`; if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(m); }
    return html`<div class="slot-block ${called === slot ? 'called' : ''}">
      <div class="slot-head"><span class="slot-n">SLOT ${slot}</span><b>${pairs.size} pairs</b>
        <span class="badge ${left ? 'gold' : 'ok'}">${left ? `${left} games to play` : 'all played'}</span>
        <button class="btn sm ${called === slot ? 'ghost' : 'gold'}" data-call="${called === slot ? '' : slot}">${called === slot ? 'Uncall' : '📣 Call slot'}</button></div>
      <div class="pair-grid">${[...pairs.values()].map((ms) => (ms[0].card ? pairCard(ms) : matchCard(ms[0])))}</div></div>`;
  })}</div>`;
}

function draw() {
  const s = d.scoring;
  const extra = d.matches.filter((m) => !m.slot || m.draw_no !== d.latestDraw);
  const drawn = d.matches.filter((m) => m.slot && m.draw_no === d.latestDraw);
  mount(root, html`
  <section class="panel neon" style="margin-bottom:16px">
    <div class="panel-title"><h2>Slots & pairs</h2>
      <span class="row" style="gap:8px;flex-wrap:wrap">
        <span class="dim">${d.teams.length} crews · ${d.round1.slotCount} slots × ${d.round1.pairsPerSlot} pairs · ${d.round1.games.length} mini-games</span>
        ${isAdmin() ? html`<button class="btn ghost sm" id="editGames">Mini-games</button>
          <button class="btn gold sm" id="drawBtn">🎲 Draw slots & pairs</button>` : ''}
      </span></div>
    <p class="dim" style="margin-top:0">The draw pairs each crew with one of a similar squad size (Cops vs Robbers), puts ${d.round1.pairsPerSlot} pairs in each slot
      (the last slot takes the rest) and hands every pair in a slot a different game card: each pair plays all the mini-games in its card's order, so no two pairs are on the same game at once. Win ${s.r1WinPoints} · Draw ${s.r1DrawPoints} · Loss ${s.r1LossPoints}; points-per-item games (like ERROR404) score each item found.</p>
    ${preview ? previewPanel() : slotBoard()}
    ${preview && drawn.some((m) => m.status !== 'done') ? html`<p class="warn" style="margin:8px 0 0">Locking in replaces the ${drawn.filter((m) => m.status !== 'done').length} unplayed matches from the current draw. Played matches and their points stay.</p>` : ''}
  </section>
  <div class="cols">
    <div class="stack">
      <section class="panel">
        <div class="panel-title"><h2>Other matches</h2><span class="dim">added by hand or from earlier draws</span></div>
        <form id="matchF" class="grid g4" style="align-items:end">
          <label class="field"><span>Mini-game</span><select class="input" name="game" required>${d.round1.games.map((g) => html`<option>${g.name}</option>`)}</select></label>
          <label class="field"><span>🚓 Cops</span><select class="input" name="copTeamId" required data-search>${teamOptions(d.teams)}</select></label>
          <label class="field"><span>💰 Robbers</span><select class="input" name="robberTeamId" required data-search>${teamOptions(d.teams)}</select></label>
          <label class="field"><span>Slot (optional)</span><input class="input" type="number" min="1" max="20" name="slot"></label>
          <div class="field" style="grid-column:1/-1"><button class="btn">+ Add match</button></div>
        </form>
        <div class="stack" style="gap:8px;margin-top:12px">${extra.length ? extra.map(matchCard) : html`<div class="empty">No extra matches.</div>`}</div>
      </section>
    </div>
    <div class="stack">
      <section class="panel">
        <div class="panel-title"><h2>Quick points</h2></div>
        <form id="ptsF">
          <label class="field"><span>Crew</span><select class="input" name="teamId" required data-search>${teamOptions(d.teams)}</select></label>
          <div class="grid g2"><label class="field"><span>Points (− to deduct)</span><input class="input" type="number" step="0.5" name="points" required></label>
          <label class="field"><span>Reason</span><input class="input" name="label" maxlength="80" placeholder="Bonus objective"></label></div>
          <button class="btn gold block">Award points</button>
        </form>
      </section>
      <section class="panel neon">
        <div class="panel-title"><h2>R1 ranking</h2></div>
        <input class="input" data-rowfilter="tbody tr" placeholder="🔍 Find a crew…" aria-label="Find a crew in the R1 ranking" style="margin-bottom:8px">
        <div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>Crew</th><th class="num">Entries</th><th class="num">Points</th></tr></thead>
        <tbody>${d.ranking.map((r, i) => html`<tr><td class="rank ${i < 3 ? `r${i + 1}` : ''}">${i + 1}</td><td>${crew(r.name, r.color)}</td><td class="num dim">${r.count}</td><td class="num"><b>${fmtPts(r.score)}</b></td></tr>`)}</tbody></table></div>
      </section>
      <section class="panel">
        <div class="panel-title"><h2>Score log</h2><span class="dim">${d.entries.length} entries</span></div>
        <input class="input" data-rowfilter="tbody tr" placeholder="🔍 Filter by crew or reason…" aria-label="Filter the score log" style="margin-bottom:8px">
        <div class="table-wrap" style="max-height:420px;overflow:auto"><table class="t"><tbody>${d.entries.slice(0, 120).map((e) => html`<tr>
          <td class="dim mono">${fmtTime(e.created_at)}</td><td>${e.team_name}</td><td class="dim">${e.label}</td><td class="num"><b class="${e.points < 0 ? 'bad' : ''}">${e.points >= 0 ? '+' : ''}${fmtPts(e.points)}</b></td>
          <td>${e.match_id ? html`<span class="dim" title="Edit via the match">match</span>` : html`<button class="icon-btn" data-dele="${e.id}" aria-label="Delete entry">✕</button>`}</td></tr>`)}</tbody></table></div>
      </section>
    </div>
  </div>`);

  const newDraw = async () => { try { preview = await api.post('/api/admin/round1/draw', { apply: false }); draw(); } catch (err) { fail(err); } };
  $('#drawBtn', root)?.addEventListener('click', newDraw);
  $('#drawAgain', root)?.addEventListener('click', newDraw);
  $('#drawCancel', root)?.addEventListener('click', () => { preview = null; draw(); });
  $('#drawSave', root)?.addEventListener('click', async () => {
    try {
      const r = await api.post('/api/admin/round1/draw', { apply: true, plan: preview });
      preview = null;
      toast(`${r.pairs} pairs drawn (${r.created} games)${r.sittingOut.length ? ` · sitting out: ${r.sittingOut.join(', ')}` : ''}`, 'ok');
      await load();
    } catch (err) { fail(err); }
  });
  $('#editGames', root)?.addEventListener('click', gamesEditor);
  $('#matchF', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.post('/api/admin/round1/matches', formData(e.target)); toast('Match added', 'ok'); await load(); } catch (err) { fail(err); }
  });
  $('#ptsF', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.post('/api/admin/round1/entries', formData(e.target)); toast('Points awarded', 'ok'); e.target.reset(); await load(); } catch (err) { fail(err); }
  });
}

function gameRow(g = {}) {
  return html`<div class="game-row">
    <input class="input" data-g="name" placeholder="Name" maxlength="40" value="${g.name || ''}">
    <select class="input" data-g="mode"><option value="winloss" ${g.mode !== 'count' ? 'selected' : ''}>Win / draw / loss</option><option value="count" ${g.mode === 'count' ? 'selected' : ''}>Points per item</option></select>
    <input class="input" data-g="unit" placeholder="item (e.g. error found)" maxlength="30" value="${g.unit || ''}">
    <input class="input" data-g="pointsEach" type="number" min="0" step="0.5" placeholder="pts each" value="${g.pointsEach || ''}">
    <button type="button" class="icon-btn" data-rm aria-label="Remove game">✕</button>
    <textarea class="input" data-g="description" rows="2" maxlength="400" placeholder="How it's played (crews see this)">${g.description || ''}</textarea>
  </div>`;
}
function gamesEditor() {
  const m = modal({
    title: 'Round 1 mini-games', wide: true,
    body: html`<form id="gf">
      <div class="grid g2" style="max-width:460px"><label class="field"><span>Number of slots</span><input class="input" type="number" name="slotCount" min="1" max="20" value="${d.round1.slotCount}"></label>
      <label class="field"><span>Pairs per slot (last slot takes the rest)</span><input class="input" type="number" name="pairsPerSlot" min="1" max="50" value="${d.round1.pairsPerSlot}"></label></div>
      <p class="dim">Game cards follow the order of this list: card 1 plays it top to bottom, card 2 starts at the second game, and so on.</p>
      <div id="grows">${d.round1.games.map(gameRow)}</div>
      <button type="button" class="btn ghost sm" id="addG">+ game</button>
      <p class="dim">"Points per item" games (like ERROR404) ask for a count per crew: points = count × points each, and the higher count wins.</p>
      <div class="row" style="justify-content:flex-end;gap:8px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save</button></div>
    </form>`,
  });
  $('#addG', m.el).addEventListener('click', () => $('#grows', m.el).insertAdjacentHTML('beforeend', String(gameRow())));
  $('#grows', m.el).addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.game-row').remove(); });
  $('#gf', m.el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const games = $$('.game-row', m.el).map((r) => Object.fromEntries($$('[data-g]', r).map((i) => [i.dataset.g, i.value.trim()]))).filter((g) => g.name);
    try { await api.put('/api/admin/settings/round1', { slotCount: e.target.slotCount.value, pairsPerSlot: e.target.pairsPerSlot.value, games }); toast('Mini-games saved', 'ok'); m.close(); await load(); } catch (err) { fail(err); }
  });
}

function countDialog(mt) {
  const g = gameOf(mt.game);
  const each = g.pointsEach || 0;
  const md = modal({ title: `${mt.game} · ${g.unit}s`, body: html`<form id="cnt">
    <p class="dim" style="margin-top:0">${each} points per ${g.unit}. More ${g.unit}s wins.</p>
    <div class="grid g2"><label class="field"><span>🚓 ${mt.cop_name}</span><input class="input" type="number" min="0" step="1" name="copCount" value="${mt.status === 'done' && each ? mt.cop_points / each : 0}" required></label>
    <label class="field"><span>💰 ${mt.robber_name}</span><input class="input" type="number" min="0" step="1" name="robberCount" value="${mt.status === 'done' && each ? mt.robber_points / each : 0}" required></label></div>
    <div class="row" style="justify-content:flex-end"><button class="btn gold">Save result</button></div></form>` });
  $('#cnt', md.el).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await api.put(`/api/admin/round1/matches/${mt.id}/result`, formData(ev.target)); md.close(); toast('Result recorded', 'ok'); await load(); } catch (err) { fail(err); }
  });
}

async function onClick(e) {
  const res = e.target.closest('[data-res]'); const del = e.target.closest('[data-delm]'); const dele = e.target.closest('[data-dele]');
  const cus = e.target.closest('[data-custom]'); const cnt = e.target.closest('[data-count]'); const call = e.target.closest('[data-call]');
  try {
    if (call) { const slot = call.dataset.call; await api.post('/api/admin/round1/call', { slot: slot ? Number(slot) : null }); toast(slot ? `Slot ${slot} called` : 'Call cleared', 'ok'); await load(); }
    if (res) { await api.put(`/api/admin/round1/matches/${res.dataset.id}/result`, { winner: res.dataset.res }); toast('Result recorded', 'ok'); await load(); }
    if (cnt) countDialog(d.matches.find((x) => x.id === Number(cnt.dataset.count)));
    if (del && await confirmBox('Delete match?', 'Points from this match will be removed too.', { danger: true })) { await api.del(`/api/admin/round1/matches/${del.dataset.delm}`); await load(); }
    if (dele && await confirmBox('Delete score entry?', 'This removes the points from the leaderboard.', { danger: true })) { await api.del(`/api/admin/scores/${dele.dataset.dele}`); await load(); }
    if (cus) {
      const m = d.matches.find((x) => x.id === Number(cus.dataset.custom));
      const md = modal({ title: `Custom result · ${m.game}`, body: html`<form id="cf">
        <label class="field"><span>Outcome</span><select class="input" name="winner"><option value="cops">Cops win</option><option value="robbers">Robbers win</option><option value="draw">Draw</option></select></label>
        <div class="grid g2"><label class="field"><span>${m.cop_name} (cops) pts</span><input class="input" type="number" step="0.5" name="copPoints" value="${m.cop_points}"></label>
        <label class="field"><span>${m.robber_name} (robbers) pts</span><input class="input" type="number" step="0.5" name="robberPoints" value="${m.robber_points}"></label></div>
        <div class="row" style="justify-content:flex-end"><button class="btn gold">Save result</button></div></form>` });
      $('#cf', md.el).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try { await api.put(`/api/admin/round1/matches/${m.id}/result`, formData(ev.target)); md.close(); await load(); } catch (err) { fail(err); }
      });
    }
  } catch (err) { fail(err); }
}

const reload = debounce(() => load().catch(() => {}), 500);
export default {
  async render(el, ctx) { root = el; ctxRef = ctx; preview = null; root.addEventListener('click', onClick); await load(); return () => root.removeEventListener('click', onClick); },
  onEvent(type) { if (['leaderboard', 'round1'].includes(type) && !preview && !document.activeElement?.closest('form, [data-rowfilter]') && !document.querySelector('.modal-bg')) reload(); },
};
