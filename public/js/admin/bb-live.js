// Project Blackbox live monitor: round control, per-crew progress, collisions, codes, transcripts.
import { api, html, mount, $, $$, crew, stars, fail, toast, confirmBox, modal, debounce, fmtTime, fmtDur } from '../core.js';
import { activityFeed } from './common.js';

let root; let m; let feed = []; let clock;

async function load() {
  [m, feed] = await Promise.all([api.get('/api/admin/blackbox/monitor'), feed.length ? feed : api.get('/api/admin/activity?limit=60')]);
  draw();
}

const PHASE = { waiting: ['waiting', ''], locked: ['jailbreaking', 'pink'], revealed: ['en route / searching', 'gold'], finished: ['all drops cleared', 'ok'] };
const RES = { correct: 'ok', wrong: 'bad', foreign: 'bad', not_revealed: '' };

function teamCard(t) {
  const [label, cls] = PHASE[t.phase] || [t.phase, ''];
  const cleared = Math.min(t.currentStep, t.totalSteps);
  return html`<section class="panel tcard ${t.lockoutUntil ? '' : ''}" style="border-color:${t.color}55">
    <div class="top"><b>${crew(t.name, t.color)}</b>${t.finishRank ? html`<span class="badge gold">#${t.finishRank} · ${fmtDur(new Date(t.finishedAt) - new Date(t.startedAt))}</span>` : html`<span class="badge ${cls}">${label}</span>`}</div>
    <div class="row" style="justify-content:space-between">${stars(cleared, t.totalSteps, { blink: t.status === 'active' })}<span class="dim">NPC: ${t.character}</span></div>
    ${t.target ? html`<div class="target"><span class="label">${t.phase === 'revealed' ? 'Heading to' : 'Next (sealed)'} · drop ${t.currentStep + 1}</span><br><b>${t.target.code_name}</b> — ${t.target.name}
      <div class="dim">${t.stepAttempts} msg on this drop${t.wrongStreak ? ` · ${t.wrongStreak} wrong code(s)` : ''}</div></div>`
      : t.status === 'finished' ? html`<div class="target"><b>🏁 All drops cleared at ${fmtTime(t.finishedAt)}</b><div class="dim">Heading back to HQ for the results.</div></div>` : ''}
    ${t.lockoutUntil ? html`<p class="bad" style="margin:4px 0">🔒 console locked until ${fmtTime(t.lockoutUntil)}</p>` : ''}
    <div class="tl" style="--n:${t.route.length}">${t.route.map((s) => html`<div class="${s.clearedAt ? 'cleared' : s.revealedAt ? 'revealed' : ''} ${s.step === t.currentStep && t.status === 'active' ? 'current' : ''}" title="${s.name}\ncode: ${s.code}\nrevealed: ${fmtTime(s.revealedAt)} (${s.revealedBy || '-'})\ncleared: ${fmtTime(s.clearedAt)}\nmessages: ${s.messages}">
      <b>${s.code_name}</b>${s.clearedAt ? fmtTime(s.clearedAt).slice(0, 5) : s.revealedAt ? 'open' : '·'}</div>`)}</div>
    <div class="actions">
      <button class="btn ghost sm" data-chat="${t.teamId}">Transcript</button>
      ${t.phase === 'locked' ? html`<button class="btn ghost sm" data-a="reveal" data-id="${t.teamId}" title="Force-reveal current drop">Reveal</button>` : ''}
      ${t.status === 'active' ? html`<button class="btn ghost sm" data-a="advance" data-id="${t.teamId}" title="Mark current drop cleared">Advance</button>` : ''}
      ${t.lockoutUntil ? html`<button class="btn ghost sm" data-a="unlock" data-id="${t.teamId}">Unlock</button>` : ''}
      <button class="btn danger sm" data-a="reset" data-id="${t.teamId}">Reset</button>
    </div></section>`;
}

function draw() {
  const r = m.round;
  mount(root, html`
  <div class="stack">
    <section class="panel neon">
      <div class="control">
        <div><span class="label">Project Blackbox</span><div class="display ${r.status === 'live' ? 'neon-text' : ''}" style="font-size:2rem">${r.status === 'live' ? html`<span class="live-dot"></span> ` : ''}${r.status.toUpperCase()}</div></div>
        <div class="clock mono" id="clock">${r.startedAt ? '' : '--:--'}</div>
        <div class="spacer"></div>
        ${r.status === 'setup' ? html`<button class="btn gold" data-round="start">🚨 Start final round</button>` : ''}
        ${r.status === 'live' ? html`<button class="btn" data-round="pause">⏸ Pause</button><button class="btn danger" data-round="end">■ End round</button>` : ''}
        ${r.status === 'paused' ? html`<button class="btn gold" data-round="resume">▶ Resume</button><button class="btn danger" data-round="end">■ End round</button>` : ''}
        ${r.status === 'ended' ? html`<button class="btn" data-round="resume" title="Reopen">↺ Reopen</button>` : ''}
        ${['live', 'paused'].includes(r.status) && !r.redAlert ? html`<button class="btn danger" id="redAlert" title="Failsafe: leak every crew's whole route">🚨 Red alert</button>` : ''}
        <button class="btn ghost" data-round="reset">Reset round</button>
      </div>
      ${r.redAlert ? html`<div class="redalert-bar">🚨 <b>RED ALERT</b> since ${fmtTime(r.redAlert.at)} · ${r.redAlert.reason} (${r.redAlert.by}). Every crew has its whole route; chat is off and the race runs on QR scans only. Reset the round to clear it.</div>` : ''}
      ${r.status === 'ended' ? html`<p class="ok" style="margin:10px 0 0">Round ended: final positions are now showing on every crew's phone.</p>`
    : m.rankings.some((x) => x.finishRank) ? html`<p class="gold" style="margin:10px 0 0">🏆 First to clear every drop: <b>${m.rankings.find((x) => x.finishRank === 1)?.name}</b>. Crews don't see positions until you press <b>End round</b> at the Incubation Center.</p>` : ''}
      ${m.collisions.length ? html`<p class="bad" style="margin:10px 0 0">⚠ Collision: ${m.collisions.map((c) => `${c.teams.join(' & ')} both heading to ${c.checkpoint} (${c.name})`).join(' · ')}</p>` : ''}
    </section>

    <div class="cols">
      <div class="teams-live">${m.teams.length ? m.teams.map(teamCard) : html`<div class="panel empty">No finalists configured. Go to Final setup.</div>`}</div>
      <div class="stack">
        <section class="panel neon">
          <div class="panel-title"><h2>Final standings</h2></div>
          <div class="podium">${m.rankings.map((x) => html`<div class="p ${x.finishRank === 1 ? 'f1' : ''}">
            <span class="rank ${x.finishRank && x.finishRank <= 3 ? `r${x.finishRank}` : ''}">${x.finishRank ? `#${x.finishRank}` : `P${x.position}`}</span>
            <span>${crew(x.name, x.color)}</span>${stars(Math.min(x.progress, x.total - 1), x.total - 1)}
            <span class="mono ${x.finishRank ? 'gold' : 'dim'}" data-elapsed="${x.finishedAt ? '' : (x.elapsedMs != null ? Date.now() - x.elapsedMs : '')}">${fmtDur(x.elapsedMs)}</span></div>`)}</div>
          <p class="dim" style="margin-bottom:0">Order: finish position, then drops cleared, then who cleared their last drop first.</p>
        </section>
        <section class="panel">
          <div class="panel-title"><h2>Cheat-code submissions</h2></div>
          <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="t"><tbody>${m.submissions.map((s) => html`<tr>
            <td class="dim mono">${fmtTime(s.created_at)}</td><td>${s.team_name}</td><td class="mono">${s.code_entered}</td>
            <td><span class="badge ${RES[s.result] ?? ''}">${s.result}</span>${s.note ? html`<div class="dim" style="font-size:.8rem">${s.note}</div>` : ''}</td></tr>`)}</tbody></table>
            ${m.submissions.length ? '' : html`<div class="empty">No codes submitted yet.</div>`}</div>
        </section>
        <section class="panel">
          <div class="panel-title"><h2>Activity</h2></div>
          <div id="feed">${activityFeed(feed)}</div>
        </section>
      </div>
    </div>
  </div>`);
  tickClock();
}

function tickClock() {
  clearInterval(clock);
  const upd = () => {
    const c = $('#clock', root); if (!c || !m.round.startedAt) return;
    c.textContent = fmtDur(Date.now() - new Date(m.round.startedAt));
    $$('[data-elapsed]', root).forEach((e) => { if (e.dataset.elapsed) e.textContent = fmtDur(Date.now() - Number(e.dataset.elapsed)); });
  };
  upd(); if (m.round.status === 'live') clock = setInterval(upd, 1000);
}

async function onClick(e) {
  const rb = e.target.closest('[data-round]'); const ab = e.target.closest('[data-a]'); const cb = e.target.closest('[data-chat]');
  try {
    if (rb) {
      const a = rb.dataset.round;
      const msg = { start: ['Start Project Blackbox?', 'Every finalist\'s NPC goes live and the clock starts now.'], end: ['End the round and reveal the results?', 'Scanning stops and every crew\'s phone shows the final positions. Do this when you announce the winner.'], reset: ['Reset the whole final round?', 'All final-round progress, chats and timestamps are wiped. Routes, NPCs and codes are kept.'] }[a];
      if (msg && !await confirmBox(msg[0], msg[1], { danger: a !== 'start', okText: a === 'start' ? 'GO LIVE' : 'Confirm' })) return;
      await api.post(`/api/admin/blackbox/round/${a}`); toast(`Round: ${a}`, 'ok'); await load();
    }
    if (ab) {
      const t = m.teams.find((x) => x.teamId === Number(ab.dataset.id));
      const a = ab.dataset.a;
      const msg = { reveal: `Force-reveal ${t.name}'s current drop?`, advance: `Mark ${t.name}'s current drop as cleared?`, finish: `Mark ${t.name} as finished now?`, reset: `Reset ALL progress for ${t.name}?` }[a];
      if (msg && !await confirmBox('HQ override', msg, { danger: a === 'reset' })) return;
      await api.post(`/api/admin/blackbox/teams/${t.teamId}/${a}`); toast('Done', 'ok'); await load();
    }
    if (cb) transcript(m.teams.find((x) => x.teamId === Number(cb.dataset.chat)));
    if (e.target.closest('#redAlert')) redAlertDialog();
  } catch (err) { fail(err); }
}

function redAlertDialog() {
  const md = modal({ title: '🚨 Trigger RED ALERT?', body: html`<form id="raf">
    <p>Every active crew instantly gets its <b>whole remaining route</b>, the NPC chat switches off, and the race continues by scanning the QR codes in order.
      Use it if the AI keys die or something goes wrong. It can't be undone without resetting the round.</p>
    <label class="field"><span>Reason (for the log)</span><input class="input" name="reason" maxlength="200" placeholder="e.g. Gemini keys rate-limited"></label>
    <label class="field"><span>Type RED to confirm</span><input class="input" name="confirm" autocomplete="off" required></label>
    <div class="row" style="justify-content:flex-end;gap:8px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn danger">🚨 Trigger red alert</button></div></form>` });
  $('#raf', md.el).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await api.post('/api/admin/blackbox/redalert', { confirm: ev.target.confirm.value.trim().toUpperCase(), reason: ev.target.reason.value }); md.close(); toast('Red alert sent to every crew', 'ok'); await load(); } catch (err) { fail(err); }
  });
}

async function transcript(t) {
  const r = await api.get(`/api/admin/blackbox/teams/${t.teamId}/chat`);
  modal({ title: `${t.name} ↔ ${t.character}`, wide: true, body: html`
    <div class="transcript">${r.messages.length ? r.messages.map((x) => html`<div class="m ${x.role}"><small>${fmtTime(x.created_at)} · drop ${x.step + 1}${x.meta?.provider ? ` · ${x.meta.provider}` : ''}${x.meta?.by ? ` · by ${x.meta.by}` : ''}</small>${x.content}</div>`) : html`<div class="empty">No messages yet.</div>`}</div>` });
}

const reload = debounce(() => load().catch(() => {}), 250);
export default {
  async render(el) { root = el; feed = []; root.addEventListener('click', onClick); await load(); return () => { root.removeEventListener('click', onClick); clearInterval(clock); }; },
  onEvent(type, d) {
    if (type === 'activity') { feed = [d, ...feed].slice(0, 60); const f = $('#feed', root); if (f) mount(f, activityFeed(feed)); }
    if (['blackbox', 'round'].includes(type)) reload();
  },
};
