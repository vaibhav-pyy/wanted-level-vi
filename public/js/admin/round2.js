import { api, html, mount, $, $$, crew, fail, toast, confirmBox, modal, debounce, fmtPts, fmtTime, fmtDateTime } from '../core.js';

let root; let d; let ctxRef;

async function load() { d = await api.get('/api/admin/round2'); draw(); }

const fileUrl = (teamId, kind = 'image', inline = false) => `/api/admin/round2/submissions/${teamId}/file?kind=${kind}${inline ? '&inline=1' : ''}`;

let tick = null; let skew = 0;
const fmtLeft = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const x = t % 60; return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`; };

function controlPanel(isAdmin) {
  const c = d.round2; const ph = d.round2Phase;
  const badge = { hidden: ['gold', 'theme hidden'], running: ['ok', 'build timer running'], ended: ['bad', "time's up"], open: ['ok', 'revealed · no timer'] }[ph];
  return html`<section class="panel neon r2-control" style="margin-bottom:16px">
    <div class="panel-title"><h2>Theme & timer</h2><span class="badge ${badge[0]}">${badge[1]}</span></div>
    <div class="r2c-grid">
      <div>
        ${ph === 'hidden' ? html`<p class="dim" style="margin-top:0">Crews see a sealed "classified" card until you reveal. The theme is not sent to their phones before that.</p>` : ''}
        ${isAdmin ? html`<form id="r2c" class="grid g3" style="align-items:end">
            <label class="field" style="grid-column:span 2"><span>Character theme</span><input class="input" name="theme" maxlength="160" value="${c.theme}" placeholder="e.g. A corrupt cop with a secret side hustle" required></label>
            <label class="field"><span>Build time (minutes)</span><input class="input" type="number" name="minutes" min="0" max="600" value="${c.timerMinutes}"></label>
            <div class="row" style="grid-column:1/-1;gap:8px;flex-wrap:wrap">
              ${ph === 'hidden' ? html`<button class="btn gold">▶ Reveal theme & start timer</button>`
    : html`<button type="button" class="btn" data-r2="extend" data-min="5">+5 min</button><button type="button" class="btn" data-r2="extend" data-min="15">+15 min</button>
                ${ph === 'running' ? html`<button type="button" class="btn danger" data-r2="end">■ End now</button>` : ''}
                <button class="btn ghost">↻ Restart with these settings</button>
                <button type="button" class="btn ghost" data-r2="hide">Hide theme again</button>`}
            </div></form>` : html`<p><span class="label">Theme</span> <b>${ph === 'hidden' ? '(hidden until HQ reveals it)' : c.theme}</b></p>`}
      </div>
      <div class="r2c-clock">
        <span class="label">${ph === 'running' ? 'Time left' : ph === 'ended' ? 'Finished' : ph === 'open' ? 'No timer' : 'Not started'}</span>
        <div class="display r2c-time ${ph === 'running' ? 'grad-title' : 'muted'}" id="r2Left">${ph === 'running' ? fmtLeft(new Date(c.endsAt) - Date.now() + skew) : ph === 'ended' ? '00:00' : '--:--'}</div>
        ${c.endsAt && ph !== 'hidden' ? html`<span class="dim">ends ${fmtTime(c.endsAt)}</span>` : ''}
      </div>
    </div>
  </section>`;
}

function submissionsPanel(isAdmin) {
  const subs = d.submissions;
  const locked = subs.filter((s) => s.submittedAt).length;
  const cfg = d.round2;
  const ai = new Map(d.entries.map((e) => [e.team_id, e]));
  const status = (s) => (!s.submitted ? html`<span class="badge bad">missing</span>`
    : s.submittedAt ? html`<span class="badge ok">✓ submitted</span>`
      : s.complete ? html`<span class="badge gold">ready, not sent</span>` : html`<span class="badge gold">draft</span>`);
  return html`<section class="panel neon" style="margin-bottom:16px">
    <div class="panel-title"><h2>Character submissions</h2>
      <span class="row" style="gap:8px">
        <span class="badge ${locked === subs.length && subs.length ? 'ok' : 'gold'}">${locked}/${subs.length} submitted</span>
        <span class="badge ${cfg.submissionsOpen ? 'ok' : 'bad'}">${cfg.submissionsOpen ? 'open' : 'closed'}</span>
        ${isAdmin ? html`<button class="btn sm ${cfg.submissionsOpen ? 'danger' : 'gold'}" id="toggleSubs">${cfg.submissionsOpen ? 'Close submissions' : 'Open submissions'}</button>
          <button class="btn ghost sm" id="editBrief">Brief & tools</button>` : ''}
      </span></div>
    <input class="input" data-rowfilter="tbody tr" placeholder="🔍 Find a crew or character…" aria-label="Find a submission" style="margin-bottom:8px">
    <div class="table-wrap" style="max-height:440px;overflow:auto"><table class="t">
      <thead><tr><th>Crew</th><th>Character</th><th>Files</th><th>Status</th><th class="num">AI score</th><th></th></tr></thead>
      <tbody>${subs.map((s) => html`<tr class="${s.status === 'disqualified' ? 'dq' : ''}">
        <td>${crew(s.name, s.color)}</td>
        <td><div class="row" style="gap:8px;flex-wrap:nowrap">${s.image ? html`<img class="thumb" src="${fileUrl(s.teamId, 'image', true)}" alt="" loading="lazy">` : ''}
          ${s.submitted ? html`<b>${s.title || '(no name)'}</b>` : html`<span class="dim">—</span>`}</div></td>
        <td class="nowrap">${s.image ? html`<a href="${fileUrl(s.teamId, 'image')}" download title="${s.image.name}">🖼 picture</a>` : ''}
          ${s.video ? html`${s.image ? html`<br>` : ''}<a href="${fileUrl(s.teamId, 'video')}" download title="${s.video.name}">🎞 video</a>` : ''}
          ${s.submitted && s.missing.length ? html`<br><small class="warn">needs ${s.missing.join(', ')}</small>` : ''}</td>
        <td>${status(s)}</td>
        <td class="num">${ai.get(s.teamId) ? html`<b class="gold">${fmtPts(ai.get(s.teamId).points)}</b>` : html`<span class="dim">—</span>`}</td>
        <td>${s.submitted ? html`<button class="btn ghost sm" data-view="${s.teamId}">View</button>` : ''}</td>
      </tr>`)}</tbody></table></div>
    ${subs.length ? '' : html`<div class="empty">No crews are entered in Round 2.</div>`}
  </section>`;
}

function judgingPanel(isAdmin) {
  const crit = d.scoring.r2Criteria;
  return html`<section class="panel neon" style="margin-bottom:16px" id="aiPanel">
    <div class="panel-title"><h2>AI judging</h2><span class="dim">${crit.map((c) => `${c.label} /${c.max}`).join(' · ')}</span></div>
    <div class="ai-steps">
      <div class="ai-step"><span class="n">1</span><div>
        <b>Download the judging pack</b>
        <p class="dim">One PDF with the instructions for the AI and every crew's character picture, name, origin and backstory (${d.entrants} crews).</p>
        ${d.entrants ? html`<a class="btn gold" href="/api/admin/round2/judging-pack" download>⇩ Judging pack (PDF)</a>` : html`<button class="btn" disabled>No submissions yet</button>`}
      </div></div>
      <div class="ai-step"><span class="n">2</span><div>
        <b>Give it to an AI</b>
        <p class="dim">Open Gemini, ChatGPT or Claude, attach the PDF and send: <i>"Judge the crews in this file and follow the instructions inside it."</i> It replies with a score file (JSON).</p>
        <details><summary>Show the instructions inside the PDF</summary><pre class="prompt-box" id="aiPrompt">${d.judgingPrompt}</pre>
          <button type="button" class="btn ghost sm" id="copyPrompt">Copy</button></details>
      </div></div>
      <div class="ai-step"><span class="n">3</span><div>
        <b>Upload the AI's score file</b>
        ${isAdmin ? html`<p class="dim">Upload the .json file, or paste the AI's reply. You see a preview first; applying replaces those crews' Round 2 scores, updates the leaderboard and shows crews their score and the top ${d.round2.showcaseCount} characters.</p>
          <form id="aiForm">
            <label class="r2-pick-admin"><input type="file" id="aiFile" accept=".json,.csv,.txt,application/json,text/plain,text/csv"> <span id="aiFileName">Choose score file…</span></label>
            <textarea class="input mono" name="text" rows="4" placeholder='or paste here: {"round":"WL6-R2","scores":[ … ]}'></textarea>
            <div class="row" style="gap:8px;margin-top:8px"><button class="btn">Preview</button></div>
          </form>` : html`<p class="dim">An admin imports the AI's scores.</p>`}
      </div></div>
    </div>
    ${isAdmin ? html`<div id="aiPreview"></div>` : ''}
  </section>`;
}

function previewTable(p) {
  return html`<div class="ai-preview">
    <div class="row" style="gap:8px;flex-wrap:wrap;margin:10px 0">
      <span class="badge ok">${p.valid} crews ready</span>
      ${p.errors ? html`<span class="badge bad">${p.errors} rows with problems (skipped)</span>` : ''}
      ${p.missing.length ? html`<span class="badge gold" title="${p.missing.map((m) => m.name).join(', ')}">${p.missing.length} submitted crews not in the file</span>` : ''}
    </div>
    <div class="table-wrap" style="max-height:320px;overflow:auto"><table class="t">
      <thead><tr><th>Crew</th>${p.criteria.map((c) => html`<th class="num">${c.label}</th>`)}<th class="num">Total</th><th>AI comment / problem</th></tr></thead>
      <tbody>${p.rows.map((r) => html`<tr class="${r.errors.length ? 'dq' : ''}">
        <td>${r.name}</td>${p.criteria.map((c) => html`<td class="num">${r.criteria[c.key] ?? '—'}</td>`)}
        <td class="num"><b>${r.errors.length && !r.superseded ? '—' : fmtPts(r.points)}</b></td>
        <td>${r.errors.length ? html`<span class="${r.superseded ? 'dim' : 'warn'}">${r.errors.join('; ')}</span>` : html`<small class="muted">${r.comment}</small>`}</td></tr>`)}</tbody></table></div>
    ${p.missing.length ? html`<p class="dim">Not in the file: ${p.missing.map((m) => m.name).join(', ')}. Their scores stay as they are.</p>` : ''}
    <div class="row" style="justify-content:flex-end;gap:8px;margin-top:10px">
      <button type="button" class="btn ghost" id="aiCancel">Cancel</button>
      <button type="button" class="btn gold" id="aiApply" ${p.valid ? '' : 'disabled'}>Apply ${p.valid} AI scores</button></div>
  </div>`;
}

function draw() {
  const crit = d.scoring.r2Criteria;
  const isAdmin = ctxRef.session.role === 'admin';
  skew = Date.now() - new Date(d.serverNow).getTime();
  mount(root, html`
  ${controlPanel(isAdmin)}
  ${submissionsPanel(isAdmin)}
  ${judgingPanel(isAdmin)}
  <div class="cols">
    <section class="panel neon">
      <div class="panel-title"><h2>R2 ranking</h2><span class="dim">top ${d.round2.showcaseCount} are shown to every crew</span></div>
      <input class="input" data-rowfilter="tbody tr" placeholder="🔍 Find a crew…" aria-label="Find a crew in the R2 ranking" style="margin-bottom:8px">
      <div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>Crew</th><th class="num">Score</th></tr></thead>
      <tbody>${d.ranking.filter((r) => r.count).map((r, i) => html`<tr><td class="rank ${i < 3 ? `r${i + 1}` : ''}">${i + 1}</td><td>${crew(r.name, r.color)}</td><td class="num"><b>${fmtPts(r.score)}</b></td></tr>`)}</tbody></table></div>
      ${d.ranking.some((r) => r.count) ? '' : html`<div class="empty">No Round 2 scores yet. Import the AI's score file above.</div>`}
    </section>
    <section class="panel">
      <div class="panel-title"><h2>AI scorecards</h2><span class="dim">${d.entries.length}${d.round2.judgedAt ? ` · imported ${fmtDateTime(d.round2.judgedAt)}` : ''}</span></div>
      <div class="stack" style="gap:8px;max-height:560px;overflow:auto">${d.entries.map((e) => html`<div class="panel" style="padding:10px 12px">
        <div class="row" style="justify-content:space-between"><b>${e.team_name}</b><span><span class="badge info">${e.judge}</span> <b class="gold">${fmtPts(e.points)}</b> ${isAdmin ? html`<button class="icon-btn" data-del="${e.id}" aria-label="Delete scorecard">✕</button>` : ''}</span></div>
        <div class="crit-chips" style="margin:6px 0">${crit.map((c) => html`<span class="badge">${c.label}: ${e.criteria?.[c.key] ?? '—'}</span>`)}</div>
        ${e.feedback ? html`<div class="muted">“${e.feedback}”</div>` : ''}</div>`)}
        ${d.entries.length ? '' : html`<div class="empty">No scorecards yet.</div>`}</div>
    </section>
  </div>`);

  $$('[data-del]', root).forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmBox('Delete scorecard?', 'This removes the crew\'s Round 2 score from the leaderboard.', { danger: true })) return;
    try { await api.del(`/api/admin/scores/${b.dataset.del}`); await load(); } catch (err) { fail(err); }
  }));
  $('#toggleSubs', root)?.addEventListener('click', async () => {
    const open = !d.round2.submissionsOpen;
    if (!open && !await confirmBox('Close submissions?', 'Crews will no longer be able to upload or change their characters. You can reopen at any time.')) return;
    try { await api.put('/api/admin/settings/round2', { submissionsOpen: open }); toast(open ? 'Submissions opened' : 'Submissions closed', 'ok'); await load(); } catch (err) { fail(err); }
  });
  $('#editBrief', root)?.addEventListener('click', () => briefEditor());
  $('#copyPrompt', root)?.addEventListener('click', () => navigator.clipboard?.writeText(d.judgingPrompt).then(() => toast('Instructions copied', 'ok'), () => toast('Select the text and copy it', 'warn')));
  wireAi();
  const f = $('#r2c', root);
  const control = async (action, extra = {}) => {
    if (action === 'hide' && !await confirmBox('Hide the theme again?', 'Crews lose the theme and the timer resets. Submissions close until you reveal again.', { danger: true })) return;
    if (action === 'end' && !await confirmBox('End Round 2 now?', 'The timer goes to zero and crews can no longer upload (after a 1-minute grace).', { danger: true, okText: 'End now' })) return;
    try {
      await api.post('/api/admin/round2/control', { action, ...extra });
      toast({ start: 'Theme revealed, timer running', extend: 'Time added', end: "Time's up", hide: 'Theme hidden' }[action], 'ok');
      await load();
    } catch (err) { fail(err); }
  };
  f?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (d.round2Phase !== 'hidden' && !await confirmBox('Restart the timer?', 'The countdown starts again from the full build time.')) return;
    control('start', { theme: f.theme.value, minutes: Number(f.minutes.value) });
  });
  $$('[data-r2]', root).forEach((b) => b.addEventListener('click', () => control(b.dataset.r2, b.dataset.min ? { minutes: Number(b.dataset.min) } : {})));
  clearInterval(tick);
  if (d.round2Phase === 'running') {
    tick = setInterval(() => {
      const el = $('#r2Left', root); if (!el) { clearInterval(tick); return; }
      const left = new Date(d.round2.endsAt) - Date.now() + skew;
      el.textContent = fmtLeft(left);
      if (left <= 0) { clearInterval(tick); load().catch(() => {}); }
    }, 1000);
  }
}

function wireAi() {
  const form = $('#aiForm', root); if (!form) return;
  const out = $('#aiPreview', root);
  let text = '';
  $('#aiFile', root).addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 90_000) { fail(new Error('That file is too big to be a score file.')); return; }
    text = await file.text();
    $('#aiFileName', root).textContent = `📄 ${file.name}`;
    form.text.value = '';
    form.requestSubmit();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = form.text.value.trim() || text;
    if (!body) { fail(new Error('Choose the score file or paste the AI\'s reply first.')); return; }
    try {
      const p = await api.post('/api/admin/round2/ai-scores', { text: body, apply: false });
      mount(out, previewTable(p));
      $('#aiCancel', out).addEventListener('click', () => { mount(out, ''); text = ''; form.reset(); $('#aiFileName', root).textContent = 'Choose score file…'; });
      $('#aiApply', out).addEventListener('click', async () => {
        if (!await confirmBox(`Apply AI scores for ${p.valid} crews?`, 'Their Round 2 scores are replaced, the leaderboard updates, and crews see their score and the top characters straight away.', { okText: 'Apply' })) return;
        try {
          const r = await api.post('/api/admin/round2/ai-scores', { text: body, apply: true });
          toast(`AI scores applied to ${r.valid} crews`, 'ok'); text = ''; await load();
        } catch (err) { fail(err); }
      });
    } catch (err) { fail(err); }
  });
}

function onClick(e) {
  const v = e.target.closest('[data-view]');
  if (v) viewSubmission(Number(v.dataset.view));
}

function viewSubmission(teamId) {
  const s = d.submissions.find((x) => x.teamId === teamId); if (!s) return;
  const isAdmin = ctxRef.session.role === 'admin';
  const ai = d.entries.find((e) => e.team_id === teamId);
  const m = modal({
    title: `${s.name} · ${s.title || 'character'}`, wide: true,
    body: html`<div class="grid g2">
      <div class="stack" style="gap:10px">
        ${s.image ? html`<img src="${fileUrl(s.teamId, 'image', true)}" alt="Character picture" class="sub-media">` : html`<div class="empty">No picture</div>`}
        ${s.video ? html`<video src="${fileUrl(s.teamId, 'video', true)}" controls playsinline preload="metadata" class="sub-media"></video>` : html`<div class="empty">No 3D video</div>`}
        <div class="row" style="gap:8px">${s.image ? html`<a class="btn ghost sm" href="${fileUrl(s.teamId, 'image')}" download>⇩ Picture</a>` : ''}${s.video ? html`<a class="btn ghost sm" href="${fileUrl(s.teamId, 'video')}" download>⇩ Video</a>` : ''}</div>
      </div>
      <div>
        <span class="label">Origin</span><p style="white-space:pre-wrap;margin:4px 0 12px">${s.origin || '—'}</p>
        <span class="label">Backstory</span><p style="white-space:pre-wrap;margin:4px 0 12px;max-height:240px;overflow:auto">${s.backstory || '—'}</p>
        ${ai ? html`<p><span class="label">AI score</span> <b class="gold">${fmtPts(ai.points)}</b> ${ai.feedback ? html`<span class="muted">“${ai.feedback}”</span>` : ''}</p>` : ''}
        <p class="dim">${s.submittedAt ? `Submitted for judging ${fmtDateTime(s.submittedAt)}` : 'Not submitted for judging yet'} · updated ${fmtDateTime(s.updatedAt)}</p>
        <form id="rv">
          <label class="field"><span>HQ note (crews don't see this)</span><textarea class="input" name="note" maxlength="500" rows="2">${s.reviewNote}</textarea></label>
          <label class="row" style="gap:8px;margin-bottom:12px"><input type="checkbox" name="reviewed" ${s.reviewed ? 'checked' : ''}> Mark as reviewed</label>
          <div class="row" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
            <span class="row" style="gap:8px">${isAdmin ? html`<button type="button" class="btn danger sm" id="clr">Clear</button>` : ''}
              ${isAdmin && s.submittedAt ? html`<button type="button" class="btn ghost sm" id="reopen">Unlock for changes</button>` : ''}</span>
            <button class="btn gold">Save</button>
          </div>
        </form>
      </div></div>`,
  });
  $('#rv', m.el).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await api.put(`/api/admin/round2/submissions/${s.teamId}/review`, { reviewed: ev.target.reviewed.checked, note: ev.target.note.value }); m.close(); await load(); } catch (err) { fail(err); }
  });
  $('#reopen', m.el)?.addEventListener('click', async () => {
    try { await api.post(`/api/admin/round2/submissions/${s.teamId}/reopen`); toast(`${s.name} can edit again (while submissions are open)`, 'ok'); m.close(); await load(); } catch (err) { fail(err); }
  });
  $('#clr', m.el)?.addEventListener('click', async () => {
    if (!await confirmBox(`Clear ${s.name}'s submission?`, 'Their character details, picture and video are deleted. They can submit again while submissions are open.', { danger: true, okText: 'Clear' })) return;
    try { await api.del(`/api/admin/round2/submissions/${s.teamId}`); m.close(); toast('Submission cleared'); await load(); } catch (err) { fail(err); }
  });
}

const KINDS = [['ai-open', 'Open-source AI'], ['ai-free', 'Free-tier AI'], ['tool', 'Build / polish tool'], ['share', 'Share / viewer']];
function toolRow(t = {}) {
  return html`<div class="tool-row"><input class="input" data-t="name" placeholder="Name" maxlength="60" value="${t.name || ''}">
    <input class="input" data-t="url" placeholder="https://…" maxlength="300" value="${t.url || ''}">
    <select class="input" data-t="kind">${KINDS.map(([k, l]) => html`<option value="${k}" ${t.kind === k ? 'selected' : ''}>${l}</option>`)}</select>
    <input class="input" data-t="note" placeholder="One-line note for crews" maxlength="200" value="${t.note || ''}">
    <button type="button" class="icon-btn" data-rm aria-label="Remove tool">✕</button></div>`;
}
function briefEditor() {
  const c = d.round2;
  const m = modal({
    title: 'Round 2 brief & tools', wide: true,
    body: html`<form id="bf">
      <p class="muted" style="margin-top:0">Everything here is shown to crews on their <b>R2</b> tab. Keep TRELLIS as the first tool: the crew app links to it.</p>
      <div class="grid g3">
        <label class="field" style="grid-column:span 2"><span>Theme</span><input class="input" name="theme" maxlength="160" value="${c.theme}"></label>
        <label class="field"><span>Deadline (shown as text)</span><input class="input" name="deadline" maxlength="60" value="${c.deadline}" placeholder="e.g. 4:30 PM"></label>
      </div>
      <label class="field"><span>Brief / instructions</span><textarea class="input" name="brief" maxlength="2000" rows="3">${c.brief}</textarea></label>
      <div class="grid g3">
        <label class="field"><span>Max upload size (MB)</span><input class="input" type="number" min="1" max="200" name="maxFileMB" value="${c.maxFileMB}"></label>
        <label class="field"><span>Top crews shown to everyone</span><input class="input" type="number" min="0" max="20" name="showcaseCount" value="${c.showcaseCount}"></label>
        <label class="row" style="gap:8px;align-self:center"><input type="checkbox" name="submissionsOpen" ${c.submissionsOpen ? 'checked' : ''}> Submissions open</label>
      </div>
      <span class="label">Tools & links</span>
      <div id="trows" style="margin-top:6px">${c.tools.map(toolRow)}</div>
      <button type="button" class="btn ghost sm" id="addT">+ tool</button>
      <div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save</button></div>
    </form>`,
  });
  $('#addT', m.el).addEventListener('click', () => $('#trows', m.el).insertAdjacentHTML('beforeend', String(toolRow())));
  $('#trows', m.el).addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.tool-row').remove(); });
  $('#bf', m.el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const tools = $$('.tool-row', m.el).map((r) => Object.fromEntries($$('[data-t]', r).map((i) => [i.dataset.t, i.value.trim()]))).filter((t) => t.name || t.url);
    try {
      await api.put('/api/admin/settings/round2', { theme: f.theme.value, deadline: f.deadline.value, brief: f.brief.value, maxFileMB: f.maxFileMB.value, showcaseCount: f.showcaseCount.value, submissionsOpen: f.submissionsOpen.checked, tools });
      toast('Round 2 brief saved', 'ok'); m.close(); await load();
    } catch (err) { fail(err); }
  });
}

const reload = debounce(() => load().catch(() => {}), 500);
export default {
  async render(el, ctx) {
    root = el; ctxRef = ctx;
    root.addEventListener('click', onClick);
    await load();
    return () => { root.removeEventListener('click', onClick); clearInterval(tick); };
  },
  onEvent(type) { if (['leaderboard', 'round2'].includes(type) && !root.querySelector('form')?.contains(document.activeElement) && !document.querySelector('.modal-bg')) reload(); },
};
