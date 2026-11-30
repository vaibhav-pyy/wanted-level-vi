// Registration CSV import: pick the export from the registration form → preview every change → apply.
// Crews sign in with username = team name, password = Pass ID; the login sheet can be downloaded or printed.
import { api, html, mount, $, fail, toast, modal, fmtDateTime } from '../core.js';

const ACTION = {
  create: ['ok', 'new'], update: ['info', 'update'], link: ['info', 'link + update'],
  unchanged: ['', 'no change'], skip: ['gold', 'skipped'], error: ['bad', 'rejected'],
};

export function openImport(onDone) {
  let csv = ''; let fileName = '';
  const m = modal({
    title: 'Import registrations', wide: true,
    body: html`<div id="imp">
      <p class="muted">Upload the CSV exported from the registration form. Crews are matched on their <b>Pass ID</b>:
        new Pass IDs become new crews, known ones are updated in place (scores and progress are kept).
        Nothing is written until you confirm.</p>
      <label class="dropzone" id="drop">
        <input type="file" id="file" accept=".csv,text/csv" hidden>
        <span class="display">⇪ Choose CSV</span><span class="dim">or drop the file here</span>
      </label>
      <div id="out"></div>
    </div>`,
    onClose: () => onDone?.(),
  });
  const out = $('#out', m.el);
  const drop = $('#drop', m.el);

  async function take(file) {
    if (!file) return;
    if (file.size > 3_000_000) { fail(new Error('That file is too large (max 3 MB).')); return; }
    fileName = file.name; csv = await file.text();
    try { showPreview(await api.post('/api/admin/teams/import', { csv, apply: false })); } catch (e) { fail(e); out.innerHTML = ''; }
  }
  $('#file', m.el).addEventListener('change', (e) => take(e.target.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); take(e.dataTransfer.files[0]); });

  function showPreview(p) {
    const s = p.summary;
    const todo = s.create + s.update;
    mount(out, html`
      <div class="row" style="justify-content:space-between;margin:12px 0 6px"><b>${fileName}</b><span class="dim">${s.total} row(s)</span></div>
      <div class="grid g4 imp-kpis">
        <div class="mission kpi"><span class="k">New crews</span><span class="v">${s.create}</span></div>
        <div class="mission kpi"><span class="k">Updated</span><span class="v">${s.update}</span></div>
        <div class="mission kpi"><span class="k">No change</span><span class="v">${s.unchanged}</span></div>
        <div class="mission kpi"><span class="k">Rejected / skipped</span><span class="v ${s.errors + s.skipped ? 'bad' : ''}">${s.errors + s.skipped}</span></div>
      </div>
      ${rowsTable(p.rows)}
      ${p.missing.length ? html`<div class="panel" style="margin-top:10px;padding:10px 12px">
        <b>${p.missing.length} imported crew(s) are not in this file</b>
        <p class="dim" style="margin:4px 0 0">They are left untouched. Disqualify or delete them on the Crews page if they withdrew:
          ${p.missing.map((x, i) => html`${i ? ', ' : ''}${x.name} <span class="mono">(${x.passId})</span>`)}</p></div>` : ''}
      <div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px">
        <button class="btn ghost" data-close>Cancel</button>
        <button class="btn gold" id="apply" ${todo ? '' : 'disabled'}>${todo ? `Import · ${s.create} new, ${s.update} updated` : 'Nothing to import'}</button>
      </div>`);
    $('#apply', out)?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const r = await api.post('/api/admin/teams/import', { csv, apply: true });
        toast(`Imported: ${r.summary.create} new, ${r.summary.update} updated`, 'ok');
        showDone(r);
      } catch (err) { fail(err); e.target.disabled = false; }
    });
  }

  function showDone(r) {
    const creds = r.credentials;
    mount(out, html`
      <div class="panel neon" style="margin-top:12px;padding:12px">
        <b>Import complete.</b> ${r.summary.create} new crew(s), ${r.summary.update} updated, ${r.summary.unchanged} unchanged.
        ${creds.length ? html`<p class="muted" style="margin:6px 0 0">Crews sign in with <b>username = team name</b> and <b>password = Pass ID</b>. Share or print the login sheet below.</p>` : ''}
      </div>
      ${creds.length ? html`
        <div class="table-wrap" id="credSheet" style="max-height:340px;overflow:auto;margin-top:10px"><table class="t">
          <thead><tr><th>Username (team name)</th><th>Password (Pass ID)</th><th>Leader</th></tr></thead>
          <tbody>${creds.map((c) => html`<tr><td><b>${c.username}</b>${c.isNew ? html` <span class="badge ok">new</span>` : ''}</td><td class="mono gold"><b>${c.password}</b></td><td>${c.leader}${c.phone ? html` <span class="dim">${c.phone}</span>` : ''}</td></tr>`)}</tbody>
        </table></div>` : ''}
      <div class="row" style="justify-content:flex-end;margin-top:14px;gap:8px">
        ${creds.length ? html`<button class="btn" id="dl">⬇ Download login sheet</button><button class="btn" id="pr">⎙ Print</button>` : ''}
        <button class="btn gold" data-close>Done</button>
      </div>`);
    $('#dl', out)?.addEventListener('click', () => download(creds));
    $('#pr', out)?.addEventListener('click', () => {
      document.body.classList.add('print-creds');
      window.addEventListener('afterprint', () => document.body.classList.remove('print-creds'), { once: true });
      window.print();
    });
  }
  return m;
}

function rowsTable(rows) {
  return html`<div class="table-wrap" style="max-height:360px;overflow:auto;margin-top:10px"><table class="t">
    <thead><tr><th>Line</th><th>Pass ID</th><th>Crew</th><th>Members</th><th>Result</th><th>Details</th></tr></thead>
    <tbody>${rows.map((r) => {
      const [cls, label] = ACTION[r.action] || ['', r.action];
      return html`<tr>
        <td class="dim">${r.line}</td>
        <td class="mono">${r.passId || '—'}</td>
        <td><b>${r.name}</b>${r.registeredAt ? html`<br><small class="dim">${fmtDateTime(r.registeredAt)}</small>` : ''}</td>
        <td title="${r.members.map((x) => x.name).join(', ')}">${r.members.length} <span class="dim">${r.members[0]?.name || ''}</span></td>
        <td><span class="badge ${cls}">${label}</span></td>
        <td class="imp-notes">${r.error ? html`<div class="bad">${r.error}</div>` : ''}${r.changes.map((c) => html`<div>${c}</div>`)}${r.warnings.map((w) => html`<div class="gold">⚠ ${w}</div>`)}</td>
      </tr>`;
    })}</tbody></table></div>`;
}

function download(creds) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Username (team name)', 'Password (Pass ID)', 'Leader', 'Leader Phone'].map(q).join(',')]
    .concat(creds.map((c) => [c.username, c.password, c.leader, c.phone].map(q).join(',')));
  const url = URL.createObjectURL(new Blob([`﻿${lines.join('\r\n')}`], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `WL6_crew_logins_${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
