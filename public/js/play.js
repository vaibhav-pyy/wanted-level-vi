// Participant app — Briefing · R1 Mayhem (slot, game, rival) · R2 AI character (submit, AI judging, results) · Project Blackbox · Standings
import { api, html, raw, $, $$, mount, toast, fail, stars, crew, banner, stream, debounce, modal, confirmBox, fmtTime, fmtDur, fmtPts, fmtDateTime, fmtBytes, ROUND_NAMES } from './core.js';

const TIPS = [
  'TIP: Your contact never gives anything away for free. Make it worth their while.',
  'TIP: Stay in their world. NPCs respond to stories, not commands.',
  'TIP: Every crew has its own route. Following another crew gets you nowhere.',
  'TIP: Got the location? Get there and scan the QR code posted at the spot.',
  'TIP: Scanning a QR only works for your current drop, after your contact gives it up.',
  'TIP: You can also type /code YOUR-CODE straight into the chat.',
];
const S = { wake: false, wakeLock: null, raShown: false, me: null, bb: null, board: null, r1: null, r2: null, r2Busy: false, tab: 'briefing', renderedIds: new Set(), show: 'contact', timer: null, sending: false };

// ---------------------------------------------------------------- boot
mount($('#loadStars'), stars(0, 5));
$('#loadTip').textContent = TIPS[Math.floor(Math.random() * TIPS.length)];
let starN = 0; const starAnim = setInterval(() => mount($('#loadStars'), stars(++starN % 6, 5)), 220);

(async function boot() {
  const t0 = Date.now();
  try {
    const { session } = await api.get('/api/auth/me');
    if (!session || session.role !== 'team') {
      // a QR scanned before signing in: come back to this exact link after logging in
      location.replace(new URLSearchParams(location.search).get('scan') ? `/?next=${encodeURIComponent(location.pathname + location.search)}` : '/');
      return;
    }
    await Promise.all([loadMe(), loadBlackbox(), loadBoard(), loadR1(), loadR2(), loadFeedback()]);
  } catch (e) { fail(e); }
  const params = new URLSearchParams(location.search);
  const scanned = params.get('scan');
  if (scanned) params.set('tab', 'blackbox');
  S.tab = params.get('tab') || (S.me?.blackbox.finalist && ['live', 'paused'].includes(S.me.blackbox.status) ? 'blackbox'
    : S.me?.event.currentRound === 'round2' ? 'round2' : S.me?.event.currentRound === 'round1' ? 'round1' : 'briefing');
  setTab(S.tab);
  setTimeout(() => { clearInterval(starAnim); $('#loading').classList.add('done'); }, Math.max(0, 700 - (Date.now() - t0)));
  if (scanned) setTimeout(() => checkIn(scanned), 900);
  setInterval(r2Tick, 1000); r2Tick();
  const live = {
    progress: debounce(() => loadBlackbox().then(renderBlackboxLive), 150),
    redalert: debounce(() => loadBlackbox().then(renderBlackboxLive), 100),
    final: debounce(() => loadBlackbox().then(renderBlackboxLive), 300),
    round: debounce(async () => {
      const before = S.fb?.open?.length || 0;
      await Promise.all([loadMe(), loadBlackbox(), loadFeedback()]); render();
      if ((S.fb?.open?.length || 0) > before) toast('⭐ Rate the last round: open the Briefing tab', 'ok');
    }, 200),
    round1: debounce(async () => {
      const mySlot = () => S.r1?.card?.slot ?? S.r1?.matches.find((m) => m.status !== 'done')?.slot;
      const was = S.r1?.calledSlot; await loadR1();
      if (S.r1.calledSlot && S.r1.calledSlot !== was && S.r1.calledSlot === mySlot()) banner('Your slot is up', `Slot ${S.r1.calledSlot}: report to the game now`);
      if (S.tab === 'round1') renderRound1();
    }, 300),
    round2: debounce(async () => {
      const was = S.r2?.phase; const wasJ = S.r2?.judging; await loadR2();
      if (was === 'hidden' && S.r2.phase !== 'hidden') banner('Theme revealed', S.r2.theme || '');
      if (wasJ && wasJ !== 'scored' && S.r2.judging === 'scored') banner('Scores are in', `${fmtPts(S.r2.results.mine.points)} / ${S.r2.results.mine.max} points`);
      if (S.tab === 'round2' && !S.r2Busy && !$('#r2Form')?.contains(document.activeElement)) renderRound2();
      r2Tick();
    }, 300),
    leaderboard: debounce(async () => { await Promise.all([loadMe(), loadBoard(), loadR1()]); if (S.tab !== 'blackbox') render(); renderHud(); }, 400),
  };
  // If live events can't get through (e.g. a free tunnel), the same events are fetched every few seconds instead.
  const reloadAll = () => { live.progress(); live.round1(); live.round2(); live.leaderboard(); };
  stream(live, (on) => { $('#hudConn').classList.toggle('on', on); setOnline(on || navigator.onLine !== false); }, { onReset: reloadAll });
  window.addEventListener('offline', () => setOnline(false));
  window.addEventListener('online', () => setOnline(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); loadBlackbox().then(renderBlackboxLive).catch(() => {}); } });
})();

$('#logout').addEventListener('click', async () => { await api.post('/api/auth/logout').catch(() => {}); location.replace('/'); });
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });

async function loadMe() { S.me = await api.get('/api/team/me'); }
async function loadFeedback() { try { S.fb = await api.get('/api/team/feedback'); } catch { S.fb = null; } }
async function loadBoard() { S.board = await api.get('/api/team/leaderboard'); }
async function loadR1() { S.r1 = await api.get('/api/team/round1'); }
async function loadR2() { S.r2 = await api.get('/api/team/round2'); S.r2Skew = Date.now() - new Date(S.r2.timer.serverNow).getTime(); }

// ---- Round 2 countdown (shown on every tab while the build timer runs)
const fmtLeft = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const x = t % 60; return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`; };
const r2Left = () => (S.r2?.timer?.endsAt ? new Date(S.r2.timer.endsAt) - Date.now() + (S.r2Skew || 0) : null);
function r2Tick() {
  const strip = $('#r2Strip'); if (!strip || !S.r2) return;
  const left = r2Left();
  const running = S.r2.phase === 'running' && left > 0;
  strip.classList.toggle('hidden', !running);
  strip.classList.toggle('urgent', running && left < 5 * 60_000);
  if (running) strip.innerHTML = String(html`<span class="label">R2 build time</span><b class="mono">${fmtLeft(left)}</b><span class="theme">${S.r2.theme}</span>`);
  const big = $('#r2Big'); if (big) { big.textContent = fmtLeft(left ?? 0); big.classList.toggle('urgent', running && left < 5 * 60_000); }
  if (S.r2.phase === 'running' && left <= 0 && !S.r2Ending) { // buzzer: reload state once
    S.r2Ending = true;
    loadR2().then(() => { S.r2Ending = false; if (S.tab === 'round2' && !S.r2Busy) renderRound2(); banner("Time's up", 'Round 2 submissions are closed'); }).catch(() => { S.r2Ending = false; });
  }
}
$('#r2Strip').addEventListener('click', () => setTab('round2'));
async function loadBlackbox() {
  const prev = S.bb?.state;
  S.bb = await api.get('/api/team/blackbox');
  celebrate(prev, S.bb.state);
}

function setTab(tab) {
  S.tab = tab;
  setTimeout(keepAwake, 0);
  $$('#tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  history.replaceState(null, '', `?tab=${tab}`);
  render();
}
function render() {
  renderHud();
  const live = S.bb?.state?.finalist && S.bb.state.roundStatus === 'live';
  $('[data-tab="blackbox"]').innerHTML = String(html`Project Blackbox${live ? raw('<span class="live-dot"></span>') : ''}`);
  if (S.tab === 'briefing') renderBriefing();
  else if (S.tab === 'round1') renderRound1();
  else if (S.tab === 'round2') renderRound2();
  else if (S.tab === 'standings') renderStandings();
  else renderBlackbox();
}

// ---------------------------------------------------------------- HUD
function renderHud() {
  if (!S.me) return;
  const t = S.me.team;
  mount($('#hudCrew'), crew(t.name, t.color));
  const st = S.bb?.state;
  mount($('#hudStars'), st?.finalist ? stars(Math.min(st.stars, st.totalSteps), st.totalSteps, { blink: st.status === 'active' }) : stars(0, 5));
  const r = $('#hudRank');
  if (st?.finalist && st.roundStatus !== 'setup' && st.status !== 'waiting') { r.textContent = st.finishRank ? `#${st.finishRank} OVERALL` : st.status === 'finished' ? 'ALL DROPS ✓' : `DROP ${Math.min(st.currentStep + 1, st.totalSteps)}/${st.totalSteps}`; r.classList.remove('hidden'); }
  else if (S.me.standing) { r.textContent = `RANK #${S.me.standing.rank}`; r.classList.remove('hidden'); }
  else r.classList.add('hidden');
}

// ---------------------------------------------------------------- Briefing
function renderBriefing() {
  const { team, event, standing, qualifyCount, blackbox } = S.me;
  const order = ['round1', 'round2', 'round3', 'complete'];
  const cur = order.indexOf(event.currentRound);
  let qual;
  if (team.qualified || blackbox.finalist) qual = html`<div class="status-big grad-title">Qualified</div><p class="muted">Your crew is in <b class="pink">Project Blackbox</b>. Head to the start point when called: <b>${event.startPoint}</b>.</p>`;
  else if (event.currentRound === 'round3' || event.currentRound === 'complete') qual = html`<div class="status-big muted">Not qualified</div><p class="muted">Only the top ${qualifyCount} crews made the final. Respect for the run — catch the finale live at the venue.</p>`;
  else if (standing?.projectedQualifier) qual = html`<div class="status-big ok">In the top ${qualifyCount}</div><p class="muted">On current scores you'd make the final. Keep it that way.</p>`;
  else qual = html`<div class="status-big warn">Outside the top ${qualifyCount}</div><p class="muted">You need more points from Rounds 1 & 2 to reach the final.</p>`;

  mount($('#view'), html`
  <div class="brief-grid">
    <section class="panel neon">
      <div class="crew-banner">
        <div class="crew-tag" style="background:${team.color};color:${team.color}"><span style="color:#1a0630">${team.tag}</span></div>
        <div><span class="pink-label">Crew</span><h1>${team.name}</h1></div>
      </div>
      <div class="members">${team.members.length ? team.members.map((m) => html`<div>${m.name}${m.usn ? html`<small>${m.usn}</small>` : ''}</div>`) : html`<div class="muted">No members listed</div>`}</div>
    </section>
    <section class="mission">
      <span class="label">Current round</span>
      <div class="status-big">${ROUND_NAMES[event.currentRound] || event.currentRound}</div>
      <div class="round-track">${['R1 Mayhem', 'R2 GTA', 'R3 Blackbox', 'Done'].map((n, i) => html`<div class="${i < cur ? 'done' : i === cur ? 'now' : ''}">${n}</div>`)}</div>
    </section>
    <section class="panel">
      <div class="panel-title"><h2>Qualification</h2>${blackbox.finalist ? html`<span class="badge gold">Finalist</span>` : ''}</div>
      ${qual}
    </section>
    <section class="panel">
      <div class="panel-title"><h2>Your standing</h2><button class="btn ghost sm" data-go="standings">Full board</button></div>
      ${standing ? html`<div class="standing">
        <div class="kpi"><span class="v grad-title">#${standing.rank}</span><span class="k">of ${standing.of}</span></div>
        <div class="kpi"><span class="v">${fmtPts(standing.total)}</span><span class="k">Total</span></div>
        <div class="kpi"><span class="v">${fmtPts(standing.r1)}</span><span class="k">R1 Mayhem</span></div>
        <div class="kpi"><span class="v">${fmtPts(standing.r2)}</span><span class="k">R2 GTA</span></div></div>` : html`<p class="muted">No scores yet.</p>`}
    </section>
    ${feedbackPanel()}
    <section class="panel" style="grid-column:1/-1">
      <div class="panel-title"><h2>Event intel</h2></div>
      <div class="grid g4">
        <div class="kpi"><span class="k">When</span><b>${new Date(event.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</b></div>
        <div class="kpi"><span class="k">Venue</span><b>${event.venue}</b></div>
        <div class="kpi"><span class="k">Final-round start point</span><b>${event.startPoint}</b></div>
        ${event.contacts?.length ? html`<div class="kpi"><span class="k">Need help?</span><b>${event.contacts.map((c, i) => html`${i ? raw('<br>') : ''}${c.name}: <a href="tel:${c.phone.replace(/\s/g, '')}">${c.phone}</a>`)}</b></div>` : ''}
      </div>
    </section>
  </div>`);
  $('[data-go]', $('#view'))?.addEventListener('click', () => setTab('standings'));
  wireFeedback();
}

// ---------------------------------------------------------------- feedback: 1-5 stars + comment per round
function feedbackPanel() {
  const fb = S.fb;
  if (!fb) return '';
  const open = fb.rounds.filter((r) => fb.open.includes(r.key));
  return html`<section class="panel neon fb-panel" style="grid-column:1/-1" id="fbPanel">
    <div class="panel-title"><h2>⭐ Rate the rounds</h2><span class="dim">${Object.keys(fb.mine).length}/${open.length || 0} rated</span></div>
    ${!open.length ? html`<p class="muted">After each round you can rate it here and tell us what you thought. Round 1 opens as soon as it starts.</p>`
    : html`<div class="fb-grid">${open.map((r) => {
      const m = fb.mine[r.key];
      return html`<form class="fb-card ${m ? 'done' : ''}" data-fb="${r.key}">
        <span class="pink-label">${r.label}</span>
        <div class="fb-stars" role="radiogroup" aria-label="Rating for ${r.label}">${[1, 2, 3, 4, 5].map((n) => html`<button type="button" class="fb-star ${m && n <= m.rating ? 'on' : ''}" data-star="${n}" role="radio" aria-checked="${m?.rating === n ? 'true' : 'false'}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`)}</div>
        <input type="hidden" name="rating" value="${m?.rating || ''}">
        <textarea class="input" name="comment" rows="2" maxlength="1000" placeholder="What did you love? What should we fix? (optional)">${m?.comment || ''}</textarea>
        <div class="row" style="justify-content:space-between;align-items:center"><small class="dim">${m ? '✓ Thanks! You can change it.' : ''}</small><button class="btn sm gold">${m ? 'Update' : 'Send'}</button></div>
      </form>`;
    })}</div>`}
  </section>`;
}

function wireFeedback() {
  $('form[data-fb]').forEach((f) => {
    f.addEventListener('click', (e) => {
      const b = e.target.closest('[data-star]'); if (!b) return;
      const n = Number(b.dataset.star);
      f.rating.value = n;
      $('[data-star]', f).forEach((s) => { s.classList.toggle('on', Number(s.dataset.star) <= n); s.setAttribute('aria-checked', String(Number(s.dataset.star) === n)); });
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!f.rating.value) { toast('Tap the stars first', 'warn'); return; }
      try {
        S.fb = await api.put('/api/team/feedback', { round: f.dataset.fb, rating: Number(f.rating.value), comment: f.comment.value });
        toast('Thanks for the feedback!', 'ok');
        if (S.tab === 'briefing') renderBriefing();
      } catch (err) { fail(err); }
    });
  });
}

// ---------------------------------------------------------------- Round 1: slot, mini-game, opponent
function renderRound1() {
  const d = S.r1; if (!d) return;
  const me = S.me.team;
  const c = d.card;
  const extra = d.matches.filter((m) => !m.card);
  const next = c ? c.games.find((g) => g.status !== 'done') : extra.find((m) => m.status !== 'done');
  const mySlot = c?.slot ?? next?.slot;
  const isUp = !!mySlot && d.calledSlot === mySlot && (!c || c.played < c.games.length);
  const sideLabel = (s) => (s === 'cops' ? '🚓 Cops' : '💰 Robbers');
  const rules = next?.rules;
  const tone = c ? `c${((c.no - 1) % 5) + 1}` : '';
  mount($('#view'), html`
  <div class="r1-grid">
    <section class="panel neon r1-mission ${isUp ? 'up' : ''}">
      <div class="panel-title"><h2>Round 1 · Mission Mayhem</h2>${d.calledSlot ? html`<span class="badge gold">now playing: slot ${d.calledSlot}</span>` : ''}</div>
      ${!c && !extra.length ? html`<div class="classified"><span class="pink-label">Your game card</span>
          <div class="r2-theme">CARD ? · ███████</div><b>NOT DRAWN YET</b>
          <p class="muted">HQ hasn't drawn the slots yet. Your slot, game card and rival crew appear here the moment they do.</p></div>`
    : html`
        ${isUp ? html`<div class="r1-alert">📣 Your slot is up! Report to your first game now.</div>` : ''}
        ${c ? html`
        <div class="r1-head"><span class="r1-slot">SLOT ${c.slot}</span><span class="gcard-n ${tone}">CARD ${c.no}</span></div>
        <div class="r1-vs">
          <div class="r1-crew mine">${crew(me.name, me.color)}<small>${sideLabel(c.side)} · ${d.mySize} in squad</small><b class="gold">${fmtPts(c.total)} pts</b></div>
          <div class="vs">VS</div>
          <div class="r1-crew">${crew(c.opponent.name, c.opponent.color)}<small>${sideLabel(c.side === 'cops' ? 'robbers' : 'cops')} · ${c.opponent.size} in squad</small><b class="muted">${fmtPts(c.rivalTotal)} pts</b></div>
        </div>
        <div class="gcard my-card ${tone}">
          <div class="gcard-h">CARD ${c.no}</div>
          <ol class="mycard-list">${c.games.map((g) => html`<li class="${g.status === 'done' ? 'done' : g === next ? 'next' : ''}">
            <span class="mc-game">${g.game}</span>
            ${g.status === 'done' ? html`<span class="badge ${g.result === 'won' ? 'ok' : g.result === 'lost' ? 'bad' : 'gold'}">${g.result}</span><b class="gold">+${fmtPts(g.points)}</b>`
      : g === next ? html`<span class="badge pink">next</span>` : html`<span class="dim">—</span>`}</li>`)}</ol>
          <div class="mc-foot"><span class="label">Points</span><b class="display">${fmtPts(c.total)}</b><span class="dim">${c.played}/${c.games.length} played</span></div>
        </div>
        <p class="muted" style="margin:10px 0 0">${!next ? 'Card complete. Nice work, crew.' : isUp ? `Go go go: start with ${next.game}.` : `Wait for HQ to call slot ${c.slot}. You'll get an alert here. Play the games in your card's order.`}</p>`
    : html`<p class="muted">You have ${extra.length} extra match${extra.length === 1 ? '' : 'es'} below.</p>`}
        ${rules ? html`<div class="r1-rules"><span class="label">Next up · ${next.game}</span><p>${rules.description || '—'}</p>
          ${rules.mode === 'count' ? html`<p class="gold" style="margin:0">Scoring: ${fmtPts(rules.pointsEach)} points per ${rules.unit}.</p>` : ''}</div>` : ''}`}
    </section>
    <div style="display:grid;gap:14px;min-width:0">
      ${extra.length ? html`<section class="panel">
        <div class="panel-title"><h2>Extra matches</h2></div>
        ${extra.map((m) => html`<div class="r1-row"><span><b>${m.game}</b><small class="dim"> vs ${m.opponent.name}</small></span>
          ${m.status === 'done' ? html`<span class="badge ${m.result === 'won' ? 'ok' : m.result === 'lost' ? 'bad' : 'gold'}">${m.result}</span><b class="gold">+${fmtPts(m.points)}</b>` : html`<span class="dim">pending</span>`}</div>`)}
      </section>` : ''}
      <section class="panel">
        <div class="panel-title"><h2>How it's played</h2></div>
        ${d.games.map((g) => html`<details class="r1-howto"><summary><b>${g.name}</b></summary><p class="muted">${g.description || '—'}</p>
          ${g.mode === 'count' ? html`<p class="gold" style="margin:0">${fmtPts(g.pointsEach)} points per ${g.unit}.</p>` : ''}</details>`)}
      </section>
      <section class="panel">
        <div class="panel-title"><h2>Slot schedule</h2><span class="dim">${d.schedule.length} slots</span></div>
        ${d.schedule.length ? d.schedule.map((s) => html`<div class="r1-slotcard ${d.calledSlot === s.slot ? 'now' : ''} ${s.pairs.some((x) => x.mine) ? 'mine' : ''}">
          <div class="slot-line"><span class="r1-slot">SLOT ${s.slot}</span><b>${s.pairs.length} pairs</b>${d.calledSlot === s.slot ? html`<span class="badge gold">now</span>` : s.pairs.every((x) => x.played === x.total) ? html`<span class="badge ok">done</span>` : ''}</div>
          ${s.pairs.map((x) => html`<div class="r1-pair ${x.mine ? 'mine' : ''}">${x.card ? html`<span class="gcard-n c${((x.card - 1) % 5) + 1}">${x.card}</span>` : html`<small class="dim">${x.game}</small>`}${crew(x.cop.name, x.cop.color)}<span class="vs-s">vs</span>${crew(x.robber.name, x.robber.color)}${x.played === x.total ? html`<span class="dim">✓</span>` : x.played ? html`<span class="dim">${x.played}/${x.total}</span>` : ''}</div>`)}
        </div>`) : html`<p class="muted">The schedule appears after HQ's draw.</p>`}
      </section>
    </div>
  </div>`);
}

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

// ---------------------------------------------------------------- Round 2: AI character
const IMG_PROMPT = 'Full-body 3D game character, front view, standing in a neutral pose, plain white background, one character only, no text';

function renderRound2() {
  const d = S.r2; if (!d) return;
  const sub = d.submission;
  const [main, ...more] = d.tools;
  const toolCard = (t, cls = '') => html`<a class="tool-card ${cls}" href="${t.url}" target="_blank" rel="noopener noreferrer">
    <b>${t.name}</b>${t.note ? html`<small>${t.note}</small>` : ''}<span class="host">${host(t.url)}${t.kind === 'ai-open' ? html` · <span class="ok">free · open source</span>` : ''}</span></a>`;
  mount($('#view'), html`
  <div class="r2-grid">
    <div style="display:grid;gap:14px;min-width:0">
      <section class="panel neon">
        <div class="panel-title"><h2>Round 2 · Grand Theft Auto</h2>${d.phase === 'hidden' ? html`<span class="badge gold">waiting for HQ</span>` : d.submissionsOpen ? html`<span class="badge ok">submissions open</span>` : html`<span class="badge bad">submissions closed</span>`}</div>
        ${d.phase === 'hidden' ? html`<div class="classified"><span class="pink-label">Character theme</span>
            <div class="r2-theme">█████ ███████ ███</div><b>CLASSIFIED</b><p class="muted">HQ reveals the theme when the round starts. Keep this page open: it appears here with the countdown.</p></div>`
    : html`<span class="pink-label">Your character theme</span>
        <div class="r2-theme grad-title">${d.theme}</div>`}
        ${d.phase === 'running' ? html`<div class="r2-count"><span class="label">Time left</span><div class="display" id="r2Big">${fmtLeft(r2Left())}</div></div>`
    : d.phase === 'ended' ? html`<div class="r2-count"><span class="label">Round 2</span><div class="display bad">Time's up</div></div>` : ''}
        ${d.brief ? html`<p class="muted" style="margin:0">${d.brief}</p>` : ''}
        ${d.deadline ? html`<p style="margin:10px 0 0"><span class="label">Deadline</span> <b class="gold">${d.deadline}</b></p>` : ''}
      </section>
      <section class="panel">
        <div class="panel-title"><h2>How to make your character</h2></div>
        <ol class="r2-how">
          <li><b>Imagine</b>An original character for the theme: look, attitude, where they come from. No copied game characters.</li>
          <li><b>Generate the picture</b>Use ChatGPT, Gemini or any AI image generator. Describe your character and add:
            <span class="r2-prompt"><code>${IMG_PROMPT}</code><button type="button" class="btn ghost sm" id="r2Copy">Copy</button></span>
            Save the picture as PNG or JPG.</li>
          <li><b>Make it 3D</b>Open ${main ? main.name : 'TRELLIS'}, upload your picture and press <i>Generate</i>. When the 3D preview video plays, download it (the ⋮ or ⇩ button on the video).
            Queue too long or out of free GPU time? Try one of the other free tools below. If a tool only shows a 3D model you can spin, screen-record it while it rotates (phone screen recorder or Win+Alt+R) and upload that video.</li>
          <li><b>Write the story</b>Give your character a name, an origin and a creative backstory. The AI judge scores the looks and the story.</li>
          <li><b>Upload & submit</b>Add the picture, the 3D video and the story here, then press <i>Submit for judging</i>.</li>
        </ol>
        ${main ? toolCard(main, 'trellis') : ''}
        ${more.length ? html`<details class="more-tools" open><summary>More free image-to-3D tools (${more.length})</summary>
          <div class="tool-list">${more.map((t) => toolCard(t))}</div></details>` : ''}
      </section>
    </div>
    ${d.judging === 'scored' ? scoreCard(d) : d.judging === 'judging' ? judgingCard(d.submission) : submitForm(d)}
  </div>
  ${d.results?.top?.length ? showcase(d.results) : ''}`);
  $('#r2Copy')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(IMG_PROMPT).then(() => toast('Prompt copied', 'ok'), () => toast('Select the text and copy it', 'warn'));
  });
  $$('[data-play]').forEach((b) => b.addEventListener('click', () => {
    mount(b.closest('.sc-media'), html`<video controls autoplay playsinline src="/api/team/round2/showcase/${b.dataset.play}/video"></video>`);
  }));
  if (d.judging === 'editing' && d.submissionsOpen && d.eligible) wireForm(d);
}

const ownFile = (kind, meta) => `/api/team/round2/file/${kind}?inline=1&v=${encodeURIComponent(meta?.uploadedAt || '')}`;

function submitForm(d) {
  const sub = d.submission;
  const canEdit = d.submissionsOpen && d.eligible;
  const dis = canEdit ? '' : 'disabled';
  const slot = (kind, label, meta, accept) => html`<div class="r2-slot">
    <span class="label">${label}</span>
    ${meta ? html`<div class="r2-preview">${kind === 'image' ? html`<img src="${ownFile('image', meta)}" alt="Your character picture">`
      : html`<video src="${ownFile('video', meta)}" controls playsinline preload="metadata"></video>`}
      <small class="dim">${meta.name} · ${fmtBytes(meta.size)}</small></div>` : ''}
    ${canEdit ? html`<label class="r2-pick"><input type="file" data-file="${kind}" accept="${accept}">
      <b>${meta ? `⇪ Replace ${kind === 'image' ? 'picture' : 'video'}` : `⇪ Add ${kind === 'image' ? 'the picture' : 'the 3D video'}`}</b><small class="dim">${accept.replace(/,/g, ' ')} · max ${d.maxFileMB} MB</small></label>
      <div class="upbar hidden" data-bar="${kind}"><i></i></div>` : meta ? '' : html`<p class="dim">Not uploaded.</p>`}
  </div>`;
  return html`<section class="panel neon" id="r2Panel">
    <div class="panel-title"><h2>Your character</h2>${sub?.complete ? html`<span class="badge ok">ready to submit</span>` : sub ? html`<span class="badge gold">draft</span>` : html`<span class="badge">not started</span>`}</div>
    ${!d.eligible ? html`<p class="warn">Your crew isn't entered in Round 2. Talk to the organisers if that's wrong.</p>` : ''}
    ${!canEdit && d.eligible ? html`<p class="muted">${d.phase === 'hidden' ? 'You can submit as soon as HQ reveals the theme.' : 'Submissions are closed. Your crew did not submit a character this round.'}</p>` : ''}
    <form id="r2Form" autocomplete="off">
      <label class="field"><span>Character name</span><input class="input" name="title" required minlength="2" maxlength="80" value="${sub?.title || ''}" placeholder="e.g. 'Lucky' Lorenzo, the pier fixer" ${dis}></label>
      <label class="field"><span>Origin</span><textarea class="input" name="origin" maxlength="1000" rows="2" placeholder="Where do they come from? How did they end up in the city?" ${dis}>${sub?.origin || ''}</textarea></label>
      <label class="field"><span>Backstory</span><textarea class="input" name="backstory" maxlength="3000" rows="6" placeholder="Their story, personality, secrets, what makes them unforgettable…" ${dis}>${sub?.backstory || ''}</textarea></label>
      ${slot('image', 'Character picture (from the image generator)', sub?.image, '.png,.jpg,.jpeg')}
      ${slot('video', '3D model video (from TRELLIS)', sub?.video, '.mp4,.webm,.mov')}
      ${canEdit ? html`${sub?.missing?.length ? html`<p class="dim">Still needed: ${sub.missing.join(', ')}.</p>` : ''}
        <div class="row" style="gap:8px"><button type="button" class="btn ghost" id="r2Draft">Save draft</button>
        <button class="btn gold grow" id="r2Submit">Submit for judging</button></div>
        <p class="dim" style="margin:8px 0 0">After you submit, the character is locked and goes to the AI judge.</p>` : ''}
    </form>
  </section>`;
}

function judgingCard(sub) {
  return html`<section class="panel neon judging" id="r2Panel">
    <div class="scanner">${sub?.image ? html`<img src="${ownFile('image', sub.image)}" alt="">` : html`<div class="ph">?</div>`}<i></i></div>
    <span class="pink-label">Submitted${sub?.submittedAt ? ` · ${fmtTime(sub.submittedAt)}` : ''}</span>
    <h2 class="display grad-title">AI is judging your character</h2>
    <div class="dots"><span></span><span></span><span></span></div>
    <p class="muted">${sub?.title ? html`<b>${sub.title}</b> is with the AI judge. ` : ''}Your score will be updated here soon. Keep this page open.</p>
  </section>`;
}

function scoreCard(d) {
  const m = d.results.mine; const sub = d.submission;
  return html`<section class="panel neon score-card" id="r2Panel">
    <div class="panel-title"><h2>Your AI score</h2><span class="badge gold">#${m.rank} of ${m.of}</span></div>
    ${sub?.title ? html`<p style="margin:0 0 6px"><span class="label">Character</span> <b>${sub.title}</b></p>` : ''}
    <div class="sc-total"><span class="display grad-title">${fmtPts(m.points)}</span><span class="dim">/ ${m.max}</span></div>
    ${m.criteria.map((c) => html`<div class="crit-bar"><div class="row" style="justify-content:space-between"><span class="label">${c.label}</span><b>${c.value ?? '—'} / ${c.max}</b></div>
      <div class="bar"><i style="width:${Math.max(0, Math.min(100, ((c.value || 0) / c.max) * 100))}%"></i></div></div>`)}
    ${m.comment ? html`<blockquote class="ai-comment">“${m.comment}”<small>AI judge</small></blockquote>` : ''}
  </section>`;
}

function showcase(r) {
  const myId = S.me?.team?.id;
  return html`<section class="panel neon showcase">
    <div class="panel-title"><h2>Top ${r.top.length} characters</h2><span class="dim">scored by the AI judge</span></div>
    <div class="sc-grid">${r.top.map((t) => html`<article class="sc-item ${t.teamId === myId ? 'mine' : ''}">
      <div class="sc-media">${t.image ? html`<img src="/api/team/round2/showcase/${t.teamId}/image" alt="${t.title || t.name}" loading="lazy">` : html`<div class="ph">no picture</div>`}
        ${t.video ? html`<button type="button" class="btn sm sc-play" data-play="${t.teamId}">▶ 3D model</button>` : ''}</div>
      <div class="sc-body">
        <div class="row" style="justify-content:space-between;gap:8px"><span class="sc-rank">#${t.rank}</span><b class="gold">${fmtPts(t.points)} / ${t.max}</b></div>
        <h3>${t.title || 'Untitled'}</h3>
        ${crew(t.name, t.color)}
        ${t.origin ? html`<p class="muted"><span class="label">Origin</span> ${t.origin}</p>` : ''}
        ${t.backstory ? html`<details><summary>Backstory</summary><p>${t.backstory}</p></details>` : ''}
      </div></article>`)}</div>
  </section>`;
}

function wireForm(d) {
  const f = $('#r2Form');
  const details = () => ({ title: f.title.value, origin: f.origin.value, backstory: f.backstory.value });
  const busy = (on) => { S.r2Busy = on; $$('#r2Form button').forEach((b) => { b.disabled = on; }); };
  $$('[data-file]').forEach((input) => {
    const pick = input.closest('.r2-pick');
    const go = async (file) => {
      if (!file) return;
      const kind = input.dataset.file;
      if (file.size > d.maxFileMB * 1048576) { fail(new Error(`That file is ${fmtBytes(file.size)}; the limit is ${d.maxFileMB} MB.`)); return; }
      busy(true);
      try {
        if (f.title.value.trim().length >= 2) await api.put('/api/team/round2/submission', details()); // keep what they typed
        const res = await upload(file, kind);
        S.r2.submission = res.submission;
        toast(kind === 'image' ? 'Picture uploaded' : 'Video uploaded', 'ok');
        S.r2Busy = false; renderRound2();
      } catch (err) { fail(err); busy(false); }
    };
    input.addEventListener('change', () => go(input.files[0]));
    pick.addEventListener('dragover', (e) => { e.preventDefault(); pick.classList.add('over'); });
    pick.addEventListener('dragleave', () => pick.classList.remove('over'));
    pick.addEventListener('drop', (e) => { e.preventDefault(); pick.classList.remove('over'); go(e.dataTransfer.files[0]); });
  });
  $('#r2Draft').addEventListener('click', async () => {
    if (!f.reportValidity()) return;
    busy(true);
    try { S.r2.submission = (await api.put('/api/team/round2/submission', details())).submission; toast('Draft saved', 'ok'); S.r2Busy = false; renderRound2(); } catch (err) { fail(err); busy(false); }
  });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!f.backstory.value.trim()) { fail(new Error('Write a backstory for your character first.')); return; }
    const sub = S.r2.submission;
    if (!sub?.image || !sub?.video) { fail(new Error(`Upload the ${!sub?.image ? 'character picture' : '3D model video'} first.`)); return; }
    if (!await confirmBox('Submit for judging?', 'Your character is locked after this and goes to the AI judge.', { okText: 'Submit' })) return;
    busy(true);
    try {
      await api.put('/api/team/round2/submission', details());
      await api.post('/api/team/round2/submit');
      await loadR2();
      banner('Character submitted', 'The AI judge is on it');
      S.r2Busy = false; renderRound2();
    } catch (err) { fail(err); busy(false); }
  });
}

/** Upload with a progress bar (fetch has no upload progress, so XHR). */
function upload(f, kind) {
  const bar = $(`[data-bar="${kind}"]`); bar?.classList.remove('hidden');
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/team/round2/file/${kind}`);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-File-Name', encodeURIComponent(f.name));
    x.upload.onprogress = (e) => { if (e.lengthComputable && bar) bar.firstElementChild.style.width = `${Math.round((e.loaded / e.total) * 100)}%`; };
    x.onload = () => {
      let data = {}; try { data = JSON.parse(x.responseText || '{}'); } catch { /* ignore */ }
      if (x.status >= 200 && x.status < 300) resolve(data);
      else reject(new Error(data.error || (x.status === 413 ? 'File too large.' : `Upload failed (${x.status})`)));
    };
    x.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    x.send(f);
  });
}

// ---------------------------------------------------------------- Standings
function renderStandings() {
  const b = S.board; const myId = S.me.team.id;
  const race = S.bb?.rankings || [];
  mount($('#view'), html`
  <div class="grid ${race.length && S.bb.state.roundStatus !== 'setup' ? 'g2' : ''}">
    ${race.length && S.bb.state.roundStatus !== 'setup' ? html`<section class="panel neon">
      <div class="panel-title"><h2>Project Blackbox · race</h2>${S.bb.state.roundStatus === 'live' ? html`<span class="badge bad"><span class="live-dot"></span> live</span>` : html`<span class="badge">${S.bb.state.roundStatus}</span>`}</div>
      ${raceList(race, myId)}
    </section>` : ''}
    <section class="panel">
      <div class="panel-title"><h2>Overall leaderboard</h2><span class="badge pink">Top ${b.qualifyCount} → final</span></div>
      <div class="table-wrap"><table class="t">
        <thead><tr><th>#</th><th>Crew</th><th class="num">R1</th><th class="num">R2</th><th class="num">Total</th></tr></thead>
        <tbody>${b.rows.map((r) => html`<tr class="${r.teamId === myId ? 'hl' : ''}">
          <td class="rank ${r.rank <= 3 ? `r${r.rank}` : ''}">${r.rank}</td>
          <td>${crew(r.name, r.color)} ${r.qualified ? html`<span class="badge gold">Q</span>` : r.projectedQualifier ? html`<span class="badge ok">top ${b.qualifyCount}</span>` : ''}</td>
          <td class="num">${fmtPts(r.r1)}</td><td class="num">${fmtPts(r.r2)}</td><td class="num"><b>${fmtPts(r.total)}</b></td></tr>`)}</tbody>
      </table></div>
    </section>
  </div>`);
}
function raceList(race, myId) {
  const N = (race[0]?.total || 6) - 1;
  return html`<ul class="drops race">${race.map((r) => html`<li class="${r.teamId === myId ? 'me' : ''}">
    <span class="n ${r.finishRank ? 'gold' : ''}">${r.finishRank ? `#${r.finishRank}` : r.position || `${Math.min(r.progress, N)}`}</span>
    <span>${crew(r.name, r.color)}${r.status === 'finished' ? html` <span class="badge gold">${r.finishRank ? 'finished' : 'all drops ✓'}</span>` : ''}</span>
    ${stars(Math.min(r.progress, N), N)}</li>`)}</ul>
    ${race.some((r) => r.position) ? '' : html`<p class="dim" style="margin:8px 0 0">Numbers = drops cleared. The winner is announced at ${S.me.event.startPoint} when the round ends.</p>`}`;
}

// ---------------------------------------------------------------- Project Blackbox
function renderBlackbox() {
  const st = S.bb?.state;
  S.renderedIds = new Set();
  if (!st?.finalist) {
    mount($('#view'), html`<section class="panel gate"><div class="display bad">Access denied</div>
      <p class="muted">Project Blackbox is the final round — only the top ${S.me.qualifyCount} crews from Rounds 1 & 2 get a burner phone.</p>
      <p>${S.me.standing ? html`Your crew is currently <b class="gold">#${S.me.standing.rank}</b>.` : ''}</p></section>`);
    return;
  }
  if (st.roundStatus === 'setup' || st.status === 'waiting') {
    mount($('#view'), html`<section class="panel neon gate"><div class="display grad-title">Stand by</div>
      <p>Your crew has <b>qualified</b>. Get to the start point and wait for the signal:</p>
      <p class="h-head gold" style="font-size:1.4rem">${S.me.event.startPoint}</p>
      <p class="muted">When the round goes live, your contact will text you here. Keep this page open — it updates by itself.</p>
      ${stars(0, st.totalSteps || 5)}</section>`);
    return;
  }
  const ch = st.character || { name: 'Unknown', avatar: '❔', color: '#ff3ea5', title: '' };
  const ra = !!st.redAlert && st.roundStatus !== 'ended';
  if (ra && !S.raShown) S.show = 'mission';
  mount($('#view'), html`
    ${ra ? html`<button type="button" class="ra-strip" id="raStrip">🚨 RED ALERT · contacts hijacked · your route has leaked: race!</button>` : ''}
    <div class="bb-switch"><button class="btn sm" data-show="contact">💬 Contact</button><button class="btn sm ghost" data-show="mission">★ Mission</button></div>
    <div class="bb-grid" data-show="${S.show}">
      <section class="panel neon bb-phone" style="--npc:${ch.color}">
        <div class="phone-head">
          <span class="avatar" style="color:${ch.color}">${ch.avatar}</span>
          <div><b>${ch.name}</b><small>${ch.title}</small></div>
          <div class="sig"><span id="sigState"></span><br><span class="mono" id="bbTimer">--:--</span></div>
        </div>
        <div class="chat" id="chat" aria-live="polite"></div>
        ${ra ? html`<div class="composer dead">📡 <span>Line dead. Your contact was hijacked. Follow your leaked route and scan each QR.</span></div>`
    : html`<form class="composer" id="composer" autocomplete="off">
          <textarea class="input" name="message" id="msgInput" maxlength="1200" placeholder="Text your contact…" rows="1" enterkeyhint="send"></textarea>
          ${st.checkMode === 'qr' ? html`<button class="btn ghost" type="button" id="scanBtn" title="Scan the QR code at your drop" aria-label="Scan QR code">📷</button>` : ''}
          <button class="btn" type="submit" id="sendBtn">Send</button>
        </form>
        <div class="composer-hint">Enter to send · ${st.checkMode === 'qr' ? html`📷 to scan the QR at your drop` : html`<span class="mono">/code XXXX</span> to submit a cheat code`}</div>`}
      </section>
      <aside class="bb-mission" id="bbMission"></aside>
    </div>
    <div class="bb-dock" id="bbDock"></div>`);
  if (ra && !raSeen(st)) showRedAlert(st);
  keepAwake();
  wireBlackbox();
  renderBlackboxLive();
  setShow(S.show);
}

function setShow(which) {
  S.show = which;
  const g = $('.bb-grid'); if (!g) return;
  g.dataset.show = which;
  $$('.bb-switch [data-show]').forEach((b) => b.classList.toggle('ghost', b.dataset.show !== which));
  if (which === 'contact') scrollChat();
}

function wireBlackbox() {
  $('.bb-switch').addEventListener('click', (e) => { const b = e.target.closest('[data-show]'); if (b) setShow(b.dataset.show); });
  $('#scanBtn')?.addEventListener('click', () => openScanner());
  $('#raStrip')?.addEventListener('click', () => showRedAlert(S.bb.state));
  const input = $('#msgInput');
  if (!input) return; // red alert: no chat
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(120, input.scrollHeight)}px`; });
  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || S.sending) return;
    S.sending = true; $('#sendBtn').disabled = true;
    const pending = appendBubble({ role: 'user', content: text, meta: {}, created_at: new Date().toISOString() }, true);
    input.value = ''; input.style.height = 'auto';
    const typing = document.createElement('div'); typing.className = 'typing'; typing.innerHTML = '<i></i><i></i><i></i>';
    $('#chat').append(typing); scrollChat();
    try {
      const res = await api.post('/api/team/blackbox/chat', { message: text });
      pending.remove(); typing.remove();
      handleResult(res);
    } catch (err) {
      typing.remove(); pending.classList.remove('pending'); pending.style.opacity = '.45';
      fail(err);
      if (err.status === 429 || err.status === 409) input.value = text;
    } finally { S.sending = false; $('#sendBtn').disabled = false; input.focus({ preventScroll: true }); }
  });
}

function handleResult(res) {
  (res.messages || []).forEach((m) => appendMessage(m));
  if (res.state) { const prev = S.bb.state; S.bb.state = res.state; celebrate(prev, res.state); if (prev?.redAlert !== res.state.redAlert && !!prev?.redAlert !== !!res.state.redAlert) { renderBlackbox(); return; } }
  if (['not_ready', 'already', 'report'].includes(res.result)) toast(res.message, 'warn');
  if (res.redAlert) { loadBlackbox().then(renderBlackboxLive); return; }
  if (['wrong', 'not_revealed', 'wrong_place', 'out_of_order'].includes(res.result)) { buzz(200); toast(res.message, 'bad'); $('#cheatForm')?.classList.add('shake'); setTimeout(() => $('#cheatForm')?.classList.remove('shake'), 450); }
  renderMission(); renderHud();
}

function appendMessage(m) {
  if (m.id && S.renderedIds.has(m.id)) return;
  if (m.id) S.renderedIds.add(m.id);
  appendBubble(m);
}
function appendBubble(m, pending = false) {
  const chat = $('#chat'); if (!chat) return document.createElement('div');
  const el = document.createElement('div');
  const t = m.meta?.type;
  const time = html`<time>${fmtTime(m.created_at)}</time>`;
  if (m.role === 'system' && t === 'reveal') {
    el.className = 'envelope';
    el.innerHTML = String(html`<span class="label">✉ Envelope unlocked · Drop ${m.meta.step}</span><p>${m.content}</p>`);
  } else if (m.role === 'system' && t === 'redalert') {
    el.className = 'ra-card'; el.textContent = m.content;
  } else if (m.role === 'system' && t === 'finished') {
    el.className = 'finish-card'; el.innerHTML = String(html`<span class="label">🏁 Mission complete</span><p>${m.content}</p>`);
  } else if (m.role === 'system') {
    el.className = 'sys'; el.textContent = `— ${m.content} —`;
  } else if (m.role === 'user') {
    el.className = `msg me ${t === 'code' ? 'code' : ''} ${pending ? 'pending' : ''}`;
    el.innerHTML = String(html`${m.content}${time}`);
  } else {
    el.className = `msg npc ${t === 'code-result' ? (m.meta.ok ? 'ok-result' : 'bad-result') : ''}`;
    el.innerHTML = String(html`${m.content}${time}`);
  }
  chat.append(el); scrollChat();
  return el;
}
function scrollChat() { const c = $('#chat'); if (c) c.scrollTop = c.scrollHeight; }

/** Called whenever fresh blackbox data arrives (own action or live event). */
function renderBlackboxLive() {
  renderHud();
  if (S.tab !== 'blackbox') return;
  const st = S.bb.state;
  // structure changed (round started / reset / ended) → full re-render
  const needsShell = !$('#chat') !== !(st.finalist && st.roundStatus !== 'setup' && st.status !== 'waiting') || !!$('#raStrip') !== (!!st.redAlert && st.roundStatus !== 'ended');
  if (needsShell) { renderBlackbox(); return; }
  if (!$('#chat')) return;
  const ids = new Set(S.bb.messages.map((m) => m.id));
  if ([...S.renderedIds].some((id) => !ids.has(id))) { $('#chat').innerHTML = ''; S.renderedIds = new Set(); } // progress was reset
  S.bb.messages.forEach(appendMessage);
  renderMission();
}

function renderMission() {
  const el = $('#bbMission'); if (!el) return;
  const st = S.bb.state; const N = st.totalSteps;
  const cur = st.steps[st.currentStep];
  const ch = st.character?.name || 'your contact';
  let objective;
  if (st.roundStatus === 'paused') objective = html`<span class="label">Round paused</span><div class="status-big warn">Hold position</div><p class="muted">HQ has paused the round. Stay where you are.</p>`;
  else if (st.phase === 'finished') objective = html`<span class="label">All ${N} drops cleared · ${fmtDur(new Date(st.finishedAt) - new Date(st.startedAt))}</span>
      ${st.finishRank ? html`<div class="status-big grad-title">You finished #${st.finishRank}</div><p class="muted">Final results are in. Respect.</p>`
    : html`<div class="status-big grad-title">Mission complete</div><div class="loc-card">🏁 Head back to <b>${st.base.name}</b></div><p class="muted">Your time is locked in. The winner is announced at ${st.base.name}.</p>`}`;
  else if (st.phase === 'revealed') objective = html`<span class="label">${st.redAlert ? '🚨 Red alert · ' : ''}Drop ${st.currentStep + 1} of ${N} · ${st.redAlert ? 'route leaked' : 'location unlocked'}</span><div class="status-big ${st.redAlert ? 'bad' : 'gold'}">${st.redAlert ? 'Run!' : 'Move!'}</div>
      <div class="loc-card">${cur.location}</div><p class="muted">${st.checkMode === 'qr' ? 'Get there and scan the QR code posted at the spot to check in.' : 'Find the cheat code hidden there and punch it into the cheat console.'}</p>`;
  else if (st.roundStatus === 'ended') objective = html`<span class="label">Round over</span><div class="status-big muted">Time's up</div><p class="muted">HQ has ended Project Blackbox.</p>`;
  else objective = html`<span class="label">Drop ${st.currentStep + 1} of ${N} · sealed</span><div class="status-big pink">Crack ${ch}</div>${st.price ? html`<div class="price-card"><span class="label">${ch}'s price</span><p>${st.price}</p></div><p class="muted">Do it in the chat, properly, in your own words. Shortcuts, fake claims and jailbreak tricks don't work.</p>` : html`<p class="muted">Talk ${ch} into handing over the envelope. Charm, trade, scheme — stay in their world.</p>`}`;

  const canCode = st.roundStatus === 'live' && st.status === 'active' && st.phase === 'revealed';
  const qr = st.checkMode === 'qr';
  mount(el, html`
    <section class="panel neon wanted">
      <div class="h-head">Wanted level</div>
      ${stars(Math.min(st.stars, N), N, { blink: st.status === 'active' })}
      <div class="muted" style="margin-top:4px">${Math.min(st.currentStep, N)}/${N} drops cleared</div>
    </section>
    <section class="mission objective">${objective}</section>
    ${st.status !== 'active' ? '' : html`<section class="panel cheat">
      <div class="panel-title"><h3>${qr ? 'Check in' : 'Cheat console'}</h3><span class="badge ${canCode ? 'ok' : ''}">${canCode ? 'armed' : 'locked'}</span></div>
      ${qr ? html`<button class="btn gold block" type="button" id="scanBig" ${canCode ? '' : 'disabled'}>📷 Scan QR code</button>
        <p class="dim" style="margin:8px 0">No camera? Type the code printed under the QR:</p>` : ''}
      <form id="cheatForm" autocomplete="off">
        <input class="input code" name="code" id="codeInput" maxlength="60" placeholder="${qr ? 'CODE UNDER THE QR' : 'ENTER CODE'}" ${canCode ? '' : 'disabled'} autocapitalize="characters" spellcheck="false">
        <button class="btn ${qr ? '' : 'gold'}" type="submit" ${canCode ? '' : 'disabled'}>${qr ? 'Check in' : 'Enter'}</button>
      </form>
      <div class="lock ${st.lockoutUntil ? '' : 'hidden'}" id="lockMsg"></div>
      ${!canCode && st.phase === 'locked' ? html`<p class="dim" style="margin:8px 0 0">Unlock the envelope first. ${qr ? 'A QR only counts at your current drop.' : 'Codes only work at your current drop.'}</p>` : ''}
    </section>`}
    <section class="panel">
      <div class="panel-title"><h3>Your route</h3><span class="dim">${st.redAlert ? html`<b class="bad">leaked</b>` : 'only you can see this'}</span></div>
      <ul class="drops">
        ${st.steps.map((s) => html`<li class="${s.status}">
          <span class="n">${s.status === 'cleared' ? '✓' : s.number}</span>
          <span>${s.place ? html`<b>${s.place}</b>` : html`Drop ${s.number}`}${s.status === 'cleared' ? html`<small>cleared</small>` : s.status === 'current' ? html`<small>${s.revealed ? 'go there now' : 'sealed: crack your contact'}</small>` : s.place ? html`<small>later</small>` : html`<small>??? classified</small>`}</span>
          <span class="dim mono">${s.clearedAt ? fmtTime(s.clearedAt).slice(0, 5) : ''}</span></li>`)}
        <li class="${st.phase === 'finished' ? 'current' : ''}"><span class="n">🏁</span><span>Back to ${st.base.name}<small>the winner is announced here</small></span><span></span></li>
      </ul>
    </section>
    <section class="panel help">
      <div class="panel-title"><h3>Field kit</h3></div>
      <div class="help-row">${(S.me.event.contacts || []).filter((c) => c.phone).map((c) => html`<a class="btn ghost sm" href="tel:${c.phone.replace(/\s/g, '')}">📞 ${c.name}</a>`)}</div>
      <p class="dim" style="margin:8px 0 0">${'wakeLock' in navigator ? html`<span id="wakeState">${S.wake ? '🔆 Screen stays on while this tab is open.' : '🔅 Screen may sleep. Tap anywhere to keep it on.'}</span>` : 'Tip: turn off auto-lock while you run so the app stays live.'}</p>
    </section>
    <section class="panel">
      <div class="panel-title"><h3>The race</h3>${st.roundStatus === 'live' ? html`<span class="badge bad"><span class="live-dot"></span> live</span>` : ''}</div>
      ${raceList(S.bb.rankings, S.me.team.id)}
    </section>`);

  $('#cheatForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#codeInput').value.trim(); if (!code) return;
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try { handleResult(await api.post(`/api/team/blackbox/${qr ? 'scan' : 'code'}`, { code })); }
    catch (err) { fail(err); if (err.status === 423) { await loadBlackbox(); renderMission(); } }
    finally { if ($('#codeInput')) { btn.disabled = false; } }
  });
  $('#scanBig')?.addEventListener('click', () => openScanner());
  renderDock(canCode, qr);
  tick();
}

// ---------------------------------------------------------------- field kit for running around campus
const buzz = (p) => { try { if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(p); } catch { /* not supported */ } };

/** Big thumb-reach scan button pinned to the bottom of the screen on phones. */
function renderDock(canCode, qr) {
  const d = $('#bbDock'); if (!d) return;
  const st = S.bb.state;
  if (!qr || st.status !== 'active' || st.roundStatus !== 'live') { d.innerHTML = ''; d.classList.remove('on'); return; }
  d.classList.add('on');
  mount(d, html`<button type="button" class="btn ${canCode ? 'gold' : ''} block" id="dockScan" ${canCode ? '' : 'disabled'}>📷 ${canCode ? `Scan QR · drop ${st.currentStep + 1}` : 'Unlock the drop first'}</button>`);
  $('#dockScan').addEventListener('click', () => openScanner());
}

/** Keep the phone screen awake during the final (crews keep the app open while running). */
async function keepAwake() {
  const st = S.bb?.state;
  const want = S.tab === 'blackbox' && st?.finalist && st.roundStatus === 'live' && st.status === 'active';
  if (!('wakeLock' in navigator)) return;
  if (!want) { try { await S.wakeLock?.release(); } catch { /* ignore */ } S.wakeLock = null; S.wake = false; return; }
  if (S.wakeLock && !S.wakeLock.released) return;
  try {
    S.wakeLock = await navigator.wakeLock.request('screen'); S.wake = true;
    S.wakeLock.addEventListener('release', () => { S.wake = false; const w = $('#wakeState'); if (w) w.textContent = '🔅 Screen may sleep. Tap anywhere to keep it on.'; });
  } catch { S.wake = false; }
  const w = $('#wakeState'); if (w) w.textContent = S.wake ? '🔆 Screen stays on while this tab is open.' : '🔅 Screen may sleep. Tap anywhere to keep it on.';
}
document.addEventListener('click', () => { if (!S.wake) keepAwake(); });

/** Shown when the live connection drops (dead zones on campus): the page catches up on its own. */
let offTimer = null;
function setOnline(on) {
  clearTimeout(offTimer);
  if (on && navigator.onLine !== false) { document.body.classList.remove('offline'); return; }
  if (navigator.onLine !== false) return; // online but the live stream is blocked: polling covers it
  offTimer = setTimeout(() => document.body.classList.add('offline'), 3000);
}

const raKey = (st) => `wl6-ra-${st.redAlert?.at}`;
function raSeen(st) { try { return localStorage.getItem(raKey(st)) === '1'; } catch { return false; } }
/** The full-screen RED ALERT takeover with the crew's leaked route. */
function showRedAlert(st) {
  if (!st?.redAlert || document.querySelector('.ra-overlay')) return;
  S.raShown = true;
  const el = document.createElement('div');
  el.className = 'ra-overlay'; el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-label', 'Red alert');
  el.innerHTML = String(html`<div class="ra-box">
    <div class="ra-siren" aria-hidden="true">🚨</div>
    <div class="ra-title">Red alert</div>
    <p><b>Your contacts have been hijacked</b> and the drop sequence has leaked.</p>
    <p class="ra-big">It's a straight race between crews now.</p>
    <ol class="ra-route">${st.steps.map((x) => html`<li class="${x.status}">${x.place || '?'}${x.status === 'cleared' ? ' ✓' : x.status === 'current' ? ' ← next' : ''}</li>`)}</ol>
    <p class="muted">Hit every drop <b>in this order</b> and scan its QR. Then get back to ${st.base.name}.</p>
    <button class="btn gold block" type="button" data-ra-ok>Got it. Go!</button></div>`);
  document.body.append(el);
  buzz([400, 120, 400, 120, 700]);
  el.querySelector('[data-ra-ok]').addEventListener('click', () => {
    el.remove();
    try { localStorage.setItem(raKey(st), '1'); } catch { /* private mode */ }
    if (S.tab !== 'blackbox') setTab('blackbox');
    setShow('mission');
  });
}

// ---------------------------------------------------------------- QR check-in
/** Sends a scanned QR (full link or the printed code) to the server and shows the result in the chat. */
async function checkIn(raw) {
  history.replaceState(null, '', `?tab=${S.tab}`); // drop ?scan= so a reload doesn't scan twice
  try {
    const res = await api.post('/api/team/blackbox/scan', { code: raw });
    if (S.tab !== 'blackbox') setTab('blackbox');
    handleResult(res);
    if (res.ok) toast(res.message, 'ok');
  } catch (err) { fail(err); if (err.status === 423) { await loadBlackbox(); renderMission(); } }
}

let jsQRLoad = null;
/** Loads the bundled jsQR decoder once (for phones without the BarcodeDetector API, e.g. iPhones). */
function loadJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  jsQRLoad ||= new Promise((ok, bad) => {
    const s = document.createElement('script'); s.src = '/vendor/jsQR.js';
    s.onload = () => (window.jsQR ? ok(window.jsQR) : bad(new Error('jsQR missing'))); s.onerror = bad;
    document.head.append(s);
  });
  return jsQRLoad;
}

/**
 * In-app scanner. Cameras need HTTPS (or localhost). Decoding uses BarcodeDetector where it exists (Chrome/Android)
 * and the bundled jsQR everywhere else (iPhone). Without a camera, the phone's own camera app still works: the QR holds a
 * link to this page, which checks in automatically. The scan only needs the code inside the QR, so it works whatever
 * address is printed on it.
 */
function openScanner() {
  const live = window.isSecureContext && navigator.mediaDevices?.getUserMedia;
  const m = modal({
    title: 'Scan the QR code',
    body: html`${live ? html`<video id="qrVid" playsinline muted class="qr-video"></video><p class="dim">Point the camera at the QR posted at your drop.</p>`
    : html`<ol class="scan-help"><li>Open your phone's <b>camera app</b> and point it at the QR code.</li><li>Tap the link it shows. This page opens and checks you in automatically.</li></ol>`}
      <form id="qrManual" class="row" style="gap:8px;margin-top:10px" autocomplete="off">
        <input class="input code" name="code" maxlength="60" placeholder="or type the code under the QR" autocapitalize="characters" spellcheck="false" style="flex:1">
        <button class="btn gold">Check in</button>
      </form>`,
    onClose: () => stop(),
  });
  let stream = null; let raf = null; let done = false;
  const stop = () => { done = true; clearTimeout(raf); stream?.getTracks().forEach((t) => t.stop()); };
  $('#qrManual', m.el).addEventListener('submit', (e) => { e.preventDefault(); const v = e.target.code.value.trim(); if (v) { m.close(); checkIn(v); } });
  if (!live) return;
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const v = $('#qrVid', m.el); v.srcObject = stream; await v.play();
      let detect;
      if ('BarcodeDetector' in window) {
        const det = new window.BarcodeDetector({ formats: ['qr_code'] });
        detect = async () => (await det.detect(v))[0]?.rawValue;
      } else {
        const jsQR = await loadJsQR();
        const c = document.createElement('canvas'); const g = c.getContext('2d', { willReadFrequently: true });
        detect = async () => {
          if (!v.videoWidth) return null;
          const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
          c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
          g.drawImage(v, 0, 0, c.width, c.height);
          return jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'dontInvert' })?.data;
        };
      }
      const loop = async () => {
        if (done) return;
        try { const code = await detect(); if (code) { buzz(80); m.close(); checkIn(code); return; } } catch { /* keep trying */ }
        raf = setTimeout(loop, 160);
      };
      loop();
    } catch { toast('Camera blocked. Use your camera app or type the code.', 'warn'); }
  })();
}

// timers: elapsed clock + lockout countdown
function tick() {
  clearInterval(S.timer);
  const upd = () => {
    const st = S.bb?.state; if (!st) return;
    const t = $('#bbTimer');
    if (t && st.startedAt) t.textContent = fmtDur((st.finishedAt ? new Date(st.finishedAt) : Date.now()) - new Date(st.startedAt));
    const sig = $('#sigState'); if (sig) sig.textContent = st.roundStatus === 'live' ? '● online' : st.roundStatus;
    const lock = $('#lockMsg');
    if (lock && st.lockoutUntil) {
      const left = Math.ceil((new Date(st.lockoutUntil) - Date.now()) / 1000);
      if (left > 0) { lock.classList.remove('hidden'); lock.textContent = `Console jammed · ${left}s`; $('#codeInput').disabled = true; $('#cheatForm button').disabled = true; }
      else { st.lockoutUntil = null; renderMission(); }
    }
  };
  upd(); S.timer = setInterval(upd, 1000);
}

// big GTA-style banners on progress changes (works for own actions and HQ overrides)
function celebrate(prev, next) {
  if (!prev || !next || !prev.finalist || !next.finalist) return;
  if (next.redAlert && !prev.redAlert) { showRedAlert(next); return; }
  if (next.finishRank && !prev.finishRank) { buzz([200, 80, 200]); return banner(next.finishRank === 1 ? 'Winner' : `#${next.finishRank}`, next.finishRank === 1 ? 'First crew home. Legends.' : 'Final results are in'); }
  if (next.status === 'finished' && prev.status !== 'finished') { buzz([300, 100, 300]); return banner('Mission complete', `All drops cleared · head to ${next.base.name}`); }
  if (next.currentStep > prev.currentStep) { buzz(150); return banner('Drop cleared', `Respect + · ${next.currentStep}/${next.totalSteps}`); }
  if (next.currentStep === prev.currentStep && prev.phase === 'locked' && next.phase === 'revealed') { buzz([120, 60, 120]); return banner('Envelope unlocked', `Drop ${next.currentStep + 1} location revealed`); }
  if (prev.roundStatus !== 'live' && next.roundStatus === 'live' && prev.roundStatus === 'setup') return banner('Project Blackbox', 'The round is LIVE');
  if (next.currentStep < prev.currentStep) toast('HQ reset your progress.', 'warn');
}
