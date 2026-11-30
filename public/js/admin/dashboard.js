import { api, html, mount, $, crew, stars, fail, toast, debounce, fmtPts, fmtDur, ROUND_NAMES } from '../core.js';
import { leaderboardTable, activityFeed } from './common.js';

let root; let data; let ctxRef;

let fb = null;
async function load() {
  const isAdmin = ctxRef.session.role === 'admin';
  [data, fb] = await Promise.all([api.get('/api/admin/overview'), isAdmin ? api.get('/api/admin/feedback').catch(() => null) : null]);
  draw();
}

function feedbackPanel() {
  if (!fb) return '';
  const avg = (a) => (a == null ? '—' : a.toFixed(1));
  return html`<section class="panel" id="fbPanel">
    <div class="panel-title"><h2>⭐ Crew feedback</h2>
      <div class="row"><span class="dim">${fb.total} ratings from ${fb.crews} crews</span><a class="btn gold sm" href="/api/admin/feedback.csv" download>⇩ Download CSV</a></div></div>
    <div class="grid g2">${fb.rounds.map((r) => html`<div class="fb-sum"><span class="pink-label">${r.label}</span>
      <div><b class="grad-title" style="font-size:1.6rem">${avg(r.average)}</b><span class="dim"> / 5 · ${r.count} ratings</span></div>
      <div class="fb-dist">${r.dist.map((n, i) => html`<span title="${i + 1}★: ${n}"><i style="height:${r.count ? Math.round((n / r.count) * 100) : 0}%"></i><small>${i + 1}★</small></span>`)}</div></div>`)}</div>
    ${fb.latest.filter((x) => x.comment).length ? html`<input class="input" data-rowfilter=".fb-c" placeholder="🔍 Filter comments…" aria-label="Filter feedback comments" style="margin:10px 0 6px">
      <div class="stack" style="gap:6px;max-height:260px;overflow:auto">${fb.latest.filter((x) => x.comment).map((x) => html`<div class="fb-c"><b>${'★'.repeat(x.rating)}</b> ${crew(x.team_name, x.color)} <span class="dim">· ${x.round}</span><div class="muted">${x.comment}</div></div>`)}</div>` : html`<p class="dim">No comments yet.</p>`}
  </section>`;
}

function draw() {
  const d = data; const isAdmin = ctxRef.session.role === 'admin';
  const bb = d.blackbox;
  mount(root, html`
  <div class="stack">
    <div class="kpis">
      <div class="mission kpi"><span class="k">Registered crews</span><span class="v grad-title">${d.counts.teams}</span></div>
      <div class="mission kpi"><span class="k">Current round</span><span class="v" style="font-size:1.6rem">${ROUND_NAMES[d.event.currentRound]}</span>
        ${isAdmin ? html`<select class="input" id="roundSel" style="margin-top:6px">${Object.entries(ROUND_NAMES).map(([k, v]) => html`<option value="${k}" ${k === d.event.currentRound ? 'selected' : ''}>${v}</option>`)}</select>` : ''}</div>
      <div class="mission kpi"><span class="k">Finalists</span><span class="v">${d.counts.finalists}<span class="dim" style="font-size:1.2rem"> / ${d.leaderboard.qualifyCount}</span></span></div>
      <div class="mission kpi"><span class="k">Project Blackbox</span><span class="v ${bb.status === 'live' ? 'bad' : ''}" style="font-size:1.8rem">${bb.status.toUpperCase()}</span>
        ${bb.startedAt ? html`<span class="dim">started ${new Date(bb.startedAt).toLocaleTimeString()}</span>` : ''}</div>
    </div>

    <div class="cols">
      <section class="panel neon">
        <div class="panel-title"><h2>Overall leaderboard</h2><div class="row"><span class="badge pink">R1 + R2 · top ${d.leaderboard.qualifyCount} qualify</span><a class="btn ghost sm" href="#/leaderboard">Open</a></div></div>
        ${d.leaderboard.tieAtCutoff ? html`<p class="warn">⚠ Tie on the qualification line — decide the last finalist manually on the Leaderboard page.</p>` : ''}
        ${leaderboardTable(d.leaderboard)}
      </section>
      <div class="stack">
        <section class="panel">
          <div class="panel-title"><h2>Round summaries</h2></div>
          <div class="grid g2">
            <div><span class="pink-label">R1 · Mission Mayhem</span>
              <p class="muted" style="margin:4px 0">${d.round1.entries} score entries · ${d.counts.matches} matches</p>
              ${d.round1.top.map((t, i) => html`<div class="row" style="justify-content:space-between"><span>${i + 1}. ${crew(t.name, t.color)}</span><b>${fmtPts(t.r1)}</b></div>`)}
              <a class="btn ghost sm" style="margin-top:8px" href="#/round1">Score R1</a></div>
            <div><span class="pink-label">R2 · Grand Theft Auto</span>
              <p class="muted" style="margin:4px 0">${d.round2.entries} judge scorecards</p>
              ${d.round2.top.map((t, i) => html`<div class="row" style="justify-content:space-between"><span>${i + 1}. ${crew(t.name, t.color)}</span><b>${fmtPts(t.r2)}</b></div>`)}
              <a class="btn ghost sm" style="margin-top:8px" href="#/round2">Score R2</a></div>
          </div>
        </section>
        <section class="panel">
          <div class="panel-title"><h2>Final round</h2>${bb.status === 'live' ? html`<span class="badge bad"><span class="live-dot"></span> live</span>` : html`<span class="badge">${bb.status}</span>`}</div>
          ${bb.rankings.length ? html`<div class="podium">${bb.rankings.map((r) => html`<div class="p ${r.finishRank === 1 ? 'f1' : ''}">
              <span class="rank ${r.finishRank && r.finishRank <= 3 ? `r${r.finishRank}` : ''}">${r.finishRank ? `#${r.finishRank}` : r.position}</span>
              <span>${crew(r.name, r.color)}</span>${stars(Math.min(r.progress, r.total - 1), r.total - 1)}<span class="mono dim">${r.elapsedMs != null && bb.status !== 'setup' ? fmtDur(r.elapsedMs) : ''}</span></div>`)}</div>`
            : html`<div class="empty">No finalists yet. Confirm the top ${d.leaderboard.qualifyCount} on the Leaderboard page.</div>`}
          ${isAdmin ? html`<div class="row" style="margin-top:10px"><a class="btn sm" href="#/bb-live">Live monitor</a><a class="btn ghost sm" href="#/bb-setup">Setup</a></div>` : ''}
        </section>
        ${feedbackPanel()}
        <section class="panel">
          <div class="panel-title"><h2>Activity</h2></div>
          <div id="feed">${activityFeed(d.activity)}</div>
        </section>
      </div>
    </div>
  </div>`);
  $('#roundSel', root)?.addEventListener('change', async (e) => {
    try { await api.put('/api/admin/settings/event', { currentRound: e.target.value }); toast('Current round updated', 'ok'); } catch (err) { fail(err); }
  });
}

const reload = debounce(() => load().catch(fail), 400);

export default {
  async render(el, ctx) { root = el; ctxRef = ctx; await load(); },
  onEvent(type, d) {
    if (type === 'activity' && data) { data.activity = [d, ...data.activity].slice(0, 25); const f = $('#feed', root); if (f) mount(f, activityFeed(data.activity)); }
    if (['leaderboard', 'round', 'blackbox', 'feedback'].includes(type)) reload();
  },
};
