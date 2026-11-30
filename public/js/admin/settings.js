import { api, html, mount, $, $$, fail, toast, confirmBox, modal, formData, ROUND_NAMES } from '../core.js';

let root; let s; let users;

async function load() { [s, users] = await Promise.all([api.get('/api/admin/settings'), api.get('/api/admin/users')]); draw(); }

const toLocalInput = (iso) => { const d = new Date(iso); if (isNaN(d)) return ''; const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

function critRow(c = {}) {
  return html`<div class="grid g3 crit-row" style="margin-bottom:6px"><input class="input" data-c="label" placeholder="Label" value="${c.label || ''}"><input class="input" data-c="max" type="number" min="1" placeholder="Max" value="${c.max || 10}"><button type="button" class="btn ghost sm" data-rmc>Remove</button><input type="hidden" data-c="key" value="${c.key || ''}"></div>`;
}

function draw() {
  const e = s.event; const sc = s.scoring;
  mount(root, html`
  <div class="cols even">
    <div class="stack">
      <section class="panel neon">
        <div class="panel-title"><h2>Event</h2></div>
        <form id="ef">
          <div class="grid g2">
            <label class="field"><span>Event name</span><input class="input" name="name" value="${e.name}" required></label>
            <label class="field"><span>Current round</span><select class="input" name="currentRound">${Object.entries(ROUND_NAMES).map(([k, v]) => html`<option value="${k}" ${k === e.currentRound ? 'selected' : ''}>${v}</option>`)}</select></label>
            <label class="field"><span>Date & time</span><input class="input" type="datetime-local" name="date" value="${toLocalInput(e.date)}"></label>
            <label class="field"><span>Venue</span><input class="input" name="venue" value="${e.venue}"></label>
          </div>
          <label class="field"><span>Organiser</span><input class="input" name="organizer" value="${e.organizer}"></label>
          <label class="field"><span>Final-round start point / base</span><input class="input" name="startPoint" value="${e.startPoint}" required></label>
          <span class="label">Contacts</span>
          <div class="grid g2" style="margin:6px 0 12px">${[0, 1].map((i) => html`<input class="input" data-cn="${i}" placeholder="Name" value="${e.contacts?.[i]?.name || ''}"><input class="input" data-cp="${i}" placeholder="Phone" value="${e.contacts?.[i]?.phone || ''}">`)}</div>
          <button class="btn gold">Save event</button>
        </form>
      </section>
      <section class="panel">
        <div class="panel-title"><h2>Scoring rules</h2></div>
        <form id="sf">
          <div class="grid g3">
            <label class="field"><span>R1 weight</span><input class="input" type="number" step="0.1" name="r1Weight" value="${sc.r1Weight}"></label>
            <label class="field"><span>R2 weight</span><input class="input" type="number" step="0.1" name="r2Weight" value="${sc.r2Weight}"></label>
            <label class="field"><span>Finalists</span><input class="input" type="number" min="1" name="qualifyCount" value="${sc.qualifyCount}"></label>
            <label class="field"><span>R1 win pts</span><input class="input" type="number" name="r1WinPoints" value="${sc.r1WinPoints}"></label>
            <label class="field"><span>R1 draw pts</span><input class="input" type="number" name="r1DrawPoints" value="${sc.r1DrawPoints}"></label>
            <label class="field"><span>R1 loss pts</span><input class="input" type="number" name="r1LossPoints" value="${sc.r1LossPoints}"></label>
          </div>
          <label class="field"><span>R2: combine judges by</span><select class="input" name="r2Aggregate"><option value="average" ${sc.r2Aggregate === 'average' ? 'selected' : ''}>average (fair if judge counts differ)</option><option value="sum" ${sc.r2Aggregate === 'sum' ? 'selected' : ''}>sum</option></select></label>
          <span class="label">R2 judging criteria</span>
          <div id="crits" style="margin-top:6px">${sc.r2Criteria.map(critRow)}</div>
          <button type="button" class="btn ghost sm" id="addCrit">+ criterion</button>
          <p class="dim">Changing criteria affects new scorecards; existing scorecards keep their totals.</p>
          <button class="btn gold">Save scoring</button>
        </form>
      </section>
    </div>
    <div class="stack">
      <section class="panel">
        <div class="panel-title"><h2>HQ accounts</h2><button class="btn gold sm" id="addUser">+ Account</button></div>
        <div class="table-wrap"><table class="t"><tbody>${users.map((u) => html`<tr><td><b>${u.username}</b> <span class="dim">${u.display_name}</span></td><td><span class="badge ${u.role === 'admin' ? 'pink' : 'info'}">${u.role}</span></td><td><button class="icon-btn" data-deluser="${u.id}" aria-label="Delete ${u.username}">✕</button></td></tr>`)}</tbody></table></div>
        <p class="dim">Judges can score Rounds 1 & 2 and view standings. They cannot see final-round routes, codes or NPC settings.</p>
        <form id="pw" class="row"><input class="input" type="password" name="password" minlength="6" placeholder="New password for me" style="flex:1" autocomplete="new-password"><button class="btn ghost">Change my password</button></form>
      </section>
      <section class="panel" style="border-color:rgba(255,77,106,.5)">
        <div class="panel-title"><h2 class="bad">Danger zone</h2></div>
        <div class="stack" style="gap:10px">
          <div class="row"><button class="btn danger sm" data-reset="scores">Clear R1 & R2 scores</button><span class="dim">removes every score entry and match</span></div>
          <div class="row"><button class="btn danger sm" data-reset="blackbox">Reset Project Blackbox</button><span class="dim">wipes final-round progress & chats</span></div>
          <div class="row"><button class="btn danger sm" data-reset="demo">Re-seed demo data</button><span class="dim">replaces ALL crews, scores, checkpoints & NPCs with mock data</span></div>
        </div>
        <p class="dim">For a clean real event: stop the server and run <span class="mono">npm run seed -- --empty</span>.</p>
      </section>
    </div>
  </div>`);
  wire();
}

function wire() {
  $('#ef', root).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = formData(ev.target);
    b.date = b.date ? new Date(b.date).toISOString() : s.event.date;
    b.contacts = [0, 1].map((i) => ({ name: $(`[data-cn="${i}"]`, root).value.trim(), phone: $(`[data-cp="${i}"]`, root).value.trim() })).filter((c) => c.name || c.phone);
    try { await api.put('/api/admin/settings/event', b); toast('Event saved', 'ok'); await load(); } catch (err) { fail(err); }
  });
  $('#addCrit', root).addEventListener('click', () => $('#crits', root).insertAdjacentHTML('beforeend', String(critRow())));
  $('#crits', root).addEventListener('click', (ev) => { if (ev.target.closest('[data-rmc]')) ev.target.closest('.crit-row').remove(); });
  $('#sf', root).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const b = formData(ev.target);
    b.r2Criteria = $$('.crit-row', root).map((r) => ({ label: $('[data-c=label]', r).value.trim(), max: Number($('[data-c=max]', r).value), key: $('[data-c=key]', r).value || $('[data-c=label]', r).value })).filter((c) => c.label);
    try { await api.put('/api/admin/settings/scoring', b); toast('Scoring saved', 'ok'); await load(); } catch (err) { fail(err); }
  });
  $('#addUser', root).addEventListener('click', () => {
    const m = modal({ title: 'New HQ account', body: html`<form id="uf">
      <div class="grid g2"><label class="field"><span>Username</span><input class="input" name="username" required minlength="3"></label>
      <label class="field"><span>Display name</span><input class="input" name="display_name"></label>
      <label class="field"><span>Password</span><input class="input" type="password" name="password" required minlength="6" autocomplete="new-password"></label>
      <label class="field"><span>Role</span><select class="input" name="role"><option value="judge">judge</option><option value="admin">admin</option></select></label></div>
      <div class="row" style="justify-content:flex-end"><button class="btn gold">Create</button></div></form>` });
    $('#uf', m.el).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try { await api.post('/api/admin/users', formData(ev.target)); m.close(); toast('Account created', 'ok'); await load(); } catch (err) { fail(err); }
    });
  });
  $$('[data-deluser]', root).forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmBox('Delete account?', 'They will no longer be able to sign in.', { danger: true })) return;
    try { await api.del(`/api/admin/users/${b.dataset.deluser}`); await load(); } catch (err) { fail(err); }
  }));
  $('#pw', root).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await api.put('/api/admin/users/me/password', formData(ev.target)); ev.target.reset(); toast('Password changed', 'ok'); } catch (err) { fail(err); }
  });
  $$('[data-reset]', root).forEach((b) => b.addEventListener('click', () => {
    const scope = b.dataset.reset;
    const m = modal({ title: 'Are you absolutely sure?', body: html`<p class="muted">${b.textContent}: this cannot be undone. Type <b class="bad">RESET</b> to confirm.</p>
      <form id="rf" class="row"><input class="input" name="confirm" autocomplete="off" style="flex:1"><button class="btn danger">Confirm</button></form>` });
    $('#rf', m.el).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try { await api.post('/api/admin/reset', { scope, confirm: ev.target.confirm.value }); m.close(); toast('Done', 'ok'); await load(); } catch (err) { fail(err); }
    });
  }));
}

export default { async render(el) { root = el; await load(); } };
