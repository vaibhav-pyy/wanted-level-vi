import { api, html, mount, $, $$, crew, fail, toast, modal, confirmBox, formData } from '../core.js';
import { openImport } from './import.js';

let root; let teams = []; let filter = '';

async function load() { teams = await api.get('/api/admin/teams'); draw(); }

function draw() {
  const list = teams.filter((t) => !filter || `${t.name} ${t.tag} ${t.login_code} ${t.pass_id || ''} ${t.members.map((m) => `${m.name} ${m.usn || ''} ${m.phone || ''} ${m.email || ''}`).join(' ')}`.toLowerCase().includes(filter));
  mount(root, html`
  <section class="panel neon">
    <div class="toolbar">
      <input class="input" id="q" placeholder="Search crews or members…" value="${filter}">
      <span class="dim">${teams.length} crews · ${teams.filter((t) => t.qualified).length} finalists</span>
      <div class="spacer"></div>
      <button class="btn" id="import">⇪ Import registrations CSV</button>
      <button class="btn gold" id="add">+ Register crew</button>
    </div>
    <div class="table-wrap"><table class="t">
      <thead><tr><th>Crew · username</th><th>Tag</th><th>Password (Pass ID)</th><th>Members</th><th>R1</th><th>R2</th><th>Status</th><th></th></tr></thead>
      <tbody>${list.map((t) => html`<tr class="${t.status === 'disqualified' ? 'dq' : ''}">
        <td>${crew(t.name, t.color)} ${t.qualified ? html`<span class="badge gold">Finalist</span>` : ''}</td>
        <td class="mono">${t.tag}</td>
        <td>${t.pass_id ? html`<b class="mono gold">${t.pass_id}</b>` : html`<span class="dim" title="No Pass ID: signs in with crew code ${t.login_code} + PIN">code <span class="mono">${t.login_code}</span> + PIN</span>`}</td>
        <td title="${t.members.map((m) => m.name).join(', ')}">${t.members.length} <span class="dim">${t.members.slice(0, 2).map((m) => m.name.split(' ')[0]).join(', ')}${t.members.length > 2 ? '…' : ''}</span></td>
        <td><input type="checkbox" class="part" data-id="${t.id}" data-k="in_round1" ${t.in_round1 ? 'checked' : ''} aria-label="In round 1"></td>
        <td><input type="checkbox" class="part" data-id="${t.id}" data-k="in_round2" ${t.in_round2 ? 'checked' : ''} aria-label="In round 2"></td>
        <td>${t.status === 'active' ? html`<span class="badge ok">active</span>` : html`<span class="badge bad">DQ</span>`}</td>
        <td><div class="actions">
          <button class="btn ghost sm" data-act="edit" data-id="${t.id}">Edit</button>
          <button class="btn ghost sm" data-act="pin" data-id="${t.id}">New PIN</button>
          <button class="btn ghost sm" data-act="dq" data-id="${t.id}">${t.status === 'active' ? 'Disqualify' : 'Reinstate'}</button>
          <button class="btn danger sm" data-act="del" data-id="${t.id}">✕</button></div></td>
      </tr>`)}</tbody></table></div>
    ${list.length ? '' : html`<div class="empty">No crews found.</div>`}
  </section>`);

  $('#q', root).addEventListener('input', (e) => { filter = e.target.value.toLowerCase(); const pos = e.target.selectionStart; draw(); const q = $('#q', root); q.focus(); q.setSelectionRange(pos, pos); });
  $('#add', root).addEventListener('click', () => editor());
  $('#import', root).addEventListener('click', () => openImport(() => load().catch(() => {})));
  $$('.part', root).forEach((c) => c.addEventListener('change', async () => {
    try { await api.put(`/api/admin/teams/${c.dataset.id}`, { [c.dataset.k]: c.checked }); toast('Saved', 'ok'); } catch (e) { fail(e); }
  }));
  root.querySelector('tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const t = teams.find((x) => x.id === Number(b.dataset.id));
    try {
      if (b.dataset.act === 'edit') editor(t);
      if (b.dataset.act === 'pin') {
        if (!await confirmBox('Issue new PIN?', `The old PIN for ${t.name} will stop working.`)) return;
        const r = await api.post(`/api/admin/teams/${t.id}/pin`);
        showCreds(t.name, t.login_code, r.pin, t.pass_id);
      }
      if (b.dataset.act === 'dq') { await api.put(`/api/admin/teams/${t.id}`, { status: t.status === 'active' ? 'disqualified' : 'active' }); await load(); }
      if (b.dataset.act === 'del') {
        if (!await confirmBox(`Delete ${t.name}?`, 'All their scores and final-round data will be removed. This cannot be undone.', { danger: true, okText: 'Delete' })) return;
        await api.del(`/api/admin/teams/${t.id}`); toast('Crew removed'); await load();
      }
    } catch (err) { fail(err); }
  });
}

function showCreds(name, code, pin, passId) {
  modal({ title: 'Crew credentials', body: html`<p>Hand these to <b>${name}</b>.${passId ? html` They sign in with <b>username = ${name}</b> and <b>password = ${passId}</b>.` : ''} The PIN below is a fallback and is shown only once.</p>
    <div class="grid g2"><div class="mission kpi"><span class="k">Username / crew code</span><span class="v mono">${name}</span><small class="dim">or ${code}</small></div><div class="mission kpi"><span class="k">PIN</span><span class="v mono gold">${pin}</span></div></div>
    <p class="dim">Login at the event URL → Crew login.</p><div class="row" style="justify-content:flex-end"><button class="btn" data-close>Done</button></div>` });
}

function memberRow(m = {}) {
  return html`<div class="member-row"><input class="input" data-m="name" placeholder="Name" value="${m.name || ''}"><input class="input" data-m="usn" placeholder="USN" value="${m.usn || ''}"><input class="input" data-m="phone" placeholder="Phone" value="${m.phone || ''}"><input class="input" data-m="email" type="email" placeholder="Email" value="${m.email || ''}"><button type="button" class="icon-btn" data-rm aria-label="Remove member">✕</button></div>`;
}

function editor(t) {
  const m = modal({
    title: t ? `Edit · ${t.name}` : 'Register crew', wide: true,
    body: html`<form id="tf">
      <div class="grid g3">
        <label class="field"><span>Crew name</span><input class="input" name="name" required maxlength="40" value="${t?.name || ''}"></label>
        <label class="field"><span>Tag (≤6)</span><input class="input" name="tag" maxlength="6" value="${t?.tag || ''}"></label>
        <label class="field"><span>Colour</span><input class="input" type="color" name="color" value="${t?.color || '#ff3ea5'}"></label>
        <label class="field"><span>Pass ID (crew password)</span><input class="input mono" name="pass_id" maxlength="40" value="${t?.pass_id || ''}" placeholder="e.g. WL6-1415"></label>
        <label class="field"><span>Crew code (PIN login)</span><input class="input" name="login_code" maxlength="20" value="${t?.login_code || ''}" placeholder="auto from tag"></label>
        ${t ? '' : html`<label class="field"><span>PIN (blank = random)</span><input class="input" name="pin" maxlength="12" inputmode="numeric"></label>`}
      </div>
      <span class="label">Members</span>
      <div id="mrows" style="margin-top:6px">${(t?.members?.length ? t.members : [{}, {}]).map(memberRow)}</div>
      <button type="button" class="btn ghost sm" id="addM">+ member</button>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">${t ? 'Save' : 'Register'}</button></div>
    </form>`,
  });
  const f = $('#tf', m.el);
  $('#addM', m.el).addEventListener('click', () => $('#mrows', m.el).insertAdjacentHTML('beforeend', String(memberRow())));
  $('#mrows', m.el).addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('.member-row').remove(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = formData(f);
    body.members = $$('.member-row', m.el).map((r) => ({ name: $('[data-m=name]', r).value.trim(), usn: $('[data-m=usn]', r).value.trim(), phone: $('[data-m=phone]', r).value.trim(), email: $('[data-m=email]', r).value.trim() })).filter((x) => x.name);
    if (!body.login_code) delete body.login_code;
    if (!body.pin) delete body.pin;
    try {
      if (t) { await api.put(`/api/admin/teams/${t.id}`, body); toast('Crew updated', 'ok'); m.close(); }
      else { const r = await api.post('/api/admin/teams', body); m.close(); showCreds(body.name, r.login_code, r.pin, r.pass_id); }
      await load();
    } catch (err) { fail(err); }
  });
}

export default { async render(el) { root = el; await load(); }, onEvent(type) { if (type === 'leaderboard') load().catch(() => {}); } };
