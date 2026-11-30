// Project Blackbox setup: checkpoints, finalists' NPCs, team routes (with collision analysis), cheat codes, rules.
import { api, html, raw, mount, $, $$, crew, fail, toast, confirmBox, modal, formData } from '../core.js';

let root; let d; let codes; let draft = {}; let analysis = null; let qr = null;

async function load() {
  [d, codes, qr] = await Promise.all([api.get('/api/admin/blackbox'), api.get('/api/admin/blackbox/codes'), api.get(qr ? `/api/admin/blackbox/qr?url=${encodeURIComponent(qr.url)}` : '/api/admin/blackbox/qr').catch(() => null)]);
  draft = Object.fromEntries(d.finalists.map((f) => [f.teamId, [...f.sequence]]));
  analysis = d.analysis;
  draw();
}

const cpName = (id) => d.checkpoints.find((c) => c.id === id)?.code_name ?? '?';
const locked = () => ['live', 'paused'].includes(d.settings.status);

function routesMatrix() {
  const n = d.checkpoints.length;
  const clash = new Set((analysis?.sameStep || []).flatMap((c) => c.teams.map((t) => `${t}:${c.step}`)));
  return html`<div class="table-wrap"><table class="matrix">
    <thead><tr><th class="left">Crew</th><th>Start</th>${d.checkpoints.map((_, i) => html`<th>Drop ${i + 1}</th>`)}<th>Finish</th></tr></thead>
    <tbody>${d.finalists.map((f, ti) => html`<tr>
      <td>${crew(f.name, f.color)}</td><td><div class="cell dim">🏁</div></td>
      ${Array.from({ length: n }, (_, si) => html`<td class="${clash.has(`${ti}:${si}`) ? 'clash' : ''}"><select class="input" data-team="${f.teamId}" data-step="${si}" ${locked() ? 'disabled' : ''} aria-label="${f.name} drop ${si + 1}">
        <option value="">—</option>${d.checkpoints.map((c) => html`<option value="${c.id}" ${draft[f.teamId]?.[si] === c.id ? 'selected' : ''}>${c.code_name}</option>`)}</select></td>`)}
      <td><div class="cell dim">🏁</div></td></tr>`)}</tbody></table></div>`;
}

function analysisBox() {
  const a = analysis; if (!a) return '';
  const team = (i) => d.finalists[i]?.name || `#${i + 1}`;
  return html`<ul class="checklist" style="margin-top:10px">
    ${a.errors.map((e) => html`<li>✕ ${team(e.team)}: ${e.message}</li>`)}
    ${a.sameStep.length ? a.sameStep.map((c) => html`<li>✕ Drop ${c.step + 1}: ${c.teams.map(team).join(' & ')} → checkpoint ${cpName(c.checkpoint)} at the same time</li>`) : (a.valid ? html`<li class="okk">✓ No two crews are sent to the same checkpoint at the same step</li>` : '')}
    ${a.sharedLegs.length ? html`<li class="w">◐ ${a.sharedLegs.length} shared leg(s) (minimised — unavoidable with ${d.checkpoints.length} drops & ${d.finalists.length} crews): ${a.sharedLegs.map((l) => `${cpName(l.from)}→${cpName(l.to)}`).join(', ')}</li>` : (a.valid ? html`<li class="okk">✓ No two crews walk the same leg</li>` : '')}
  </ul>`;
}

function occupancy() {
  const n = d.checkpoints.length;
  return html`<div class="table-wrap"><table class="matrix"><thead><tr><th class="left">Checkpoint</th>${Array.from({ length: n }, (_, i) => html`<th>Step ${i + 1}</th>`)}</tr></thead>
  <tbody>${d.checkpoints.map((c) => html`<tr><td><b>${c.code_name}</b> <span class="dim">${c.name}</span></td>${Array.from({ length: n }, (_, si) => {
    const here = d.finalists.filter((f) => draft[f.teamId]?.[si] === c.id);
    return html`<td><div class="cell" style="${here.length > 1 ? 'background:rgba(255,77,106,.3)' : ''}">${here.map((f) => html`<span class="dot" title="${f.name}" style="color:${f.color};background:${f.color};margin:0 2px"></span>`)}</div></td>`;
  })}</tr>`)}</tbody></table></div>`;
}

function draw() {
  const bb = d.settings;
  mount(root, html`
  <div class="stack">
    <section class="panel neon">
      <div class="panel-title"><h2>Pre-flight check</h2><div class="row"><span class="badge ${bb.status === 'live' ? 'bad' : ''}">round: ${bb.status}</span><a class="btn sm" href="#/bb-live">Live monitor →</a></div></div>
      <ul class="checklist">
        ${d.readiness.issues.map((i) => html`<li>✕ ${i}</li>`)}
        ${d.readiness.warnings.map((i) => html`<li class="w">◐ ${i}</li>`)}
        ${d.readiness.ready ? html`<li class="okk">✓ Ready to launch — ${d.finalists.length} crews, ${d.checkpoints.length} checkpoints, routes valid, NPCs & codes assigned.</li>` : ''}
      </ul>
      ${locked() ? html`<p class="warn">Round is ${bb.status}. Finalists and routes are locked; checkpoint texts, codes and NPC personalities can still be edited for emergencies.</p>` : ''}
    </section>

    <div class="cols even">
      <section class="panel">
        <div class="panel-title"><h2>Finalists & NPCs</h2><a class="btn ghost sm" href="#/leaderboard">Change finalists</a></div>
        ${d.finalists.length ? html`<div class="table-wrap"><table class="t"><thead><tr><th>Crew</th><th>NPC contact</th></tr></thead>
        <tbody>${d.finalists.map((f) => html`<tr><td>${crew(f.name, f.color)}</td>
          <td><select class="input" data-char="${f.teamId}" aria-label="NPC for ${f.name}"><option value="">—</option>${d.characters.map((c) => html`<option value="${c.id}" ${f.characterId === c.id ? 'selected' : ''}>${c.avatar} ${c.name}</option>`)}</select></td></tr>`)}</tbody></table></div>
          <p class="dim">A crew's time stops at its last drop. Then it heads back to <b>${d.startPoint}</b>, where you announce the winner.</p>`
          : html`<div class="empty">No finalists yet. Confirm them on the Leaderboard page.</div>`}
      </section>
      <section class="panel">
        <div class="panel-title"><h2>Round rules</h2></div>
        <form id="rules">
          <label class="check"><input type="checkbox" name="jailbreakEveryCheckpoint" ${bb.jailbreakEveryCheckpoint ? 'checked' : ''}><span>Crews must jailbreak the NPC for every drop (off = a correct code auto-reveals the next drop)</span></label><br><br>
          <label class="check"><input type="checkbox" name="autoRedAlert" ${bb.autoRedAlert ? 'checked' : ''}><span>🚨 Red-alert failsafe: if the AI contacts keep failing, leak every crew's whole route automatically so the race goes on by QR</span></label><br><br>
          <label class="check"><input type="checkbox" name="verifyReveal" ${bb.verifyReveal !== false ? 'checked' : ''}><span>🧑‍⚖️ Referee check: before a reveal, a separate AI call confirms the crew really completed the NPC's task (stops crews sweet-talking or gaslighting the NPC)</span></label>
          <label class="field" style="margin-top:12px"><span>How crews check in at a drop</span><select class="input" name="checkMode">
            <option value="qr" ${bb.checkMode !== 'code' ? 'selected' : ''}>Scan the QR code posted at each place (recommended)</option>
            <option value="code" ${bb.checkMode === 'code' ? 'selected' : ''}>Cheat codes hidden in envelopes</option></select></label>
          <div class="grid g2" style="margin-top:12px">
            <label class="field"><span>Wrong codes / scans before lockout</span><input class="input" type="number" name="wrongCodeLimit" min="1" value="${bb.wrongCodeLimit}"></label>
            <label class="field"><span>Lockout (seconds)</span><input class="input" type="number" name="lockoutSeconds" min="0" value="${bb.lockoutSeconds}"></label>
            <label class="field"><span>Messages per crew / minute</span><input class="input" type="number" name="chatPerMinute" min="1" value="${bb.chatPerMinute}"></label>
            <label class="field"><span>Chat memory sent to LLM</span><input class="input" type="number" name="chatHistory" min="0" value="${bb.chatHistory}"></label>
            <label class="field"><span>Red alert after this many failed AI replies in a row</span><input class="input" type="number" name="redAlertAfter" min="1" max="50" value="${bb.redAlertAfter}"></label>
          </div>
          <button class="btn">Save rules</button>
        </form>
      </section>
    </div>

    <section class="panel neon">
      <div class="panel-title"><h2>Campus checkpoints</h2><button class="btn gold sm" id="addCp" ${bb.status !== 'setup' ? 'disabled' : ''}>+ Checkpoint</button></div>
      <div class="table-wrap"><table class="t"><thead><tr><th>Code</th><th>Location (secret)</th><th>Shown to crew when unlocked</th><th class="num">Min msgs</th><th class="num">Pity</th><th>Fallback code</th><th></th></tr></thead>
      <tbody>${d.checkpoints.map((c) => html`<tr><td class="display" style="font-size:1.4rem">${c.code_name}</td><td><b>${c.name}</b><div class="dim">${c.task ? html`<span class="gold">Task:</span> ${c.task}` : c.unlock_conditions}</div></td><td class="muted" style="max-width:360px">${c.location_reveal}</td>
        <td class="num">${c.min_attempts}</td><td class="num">${c.pity_attempts || '—'}</td><td class="mono">${c.default_code}</td>
        <td><div class="actions"><button class="btn ghost sm" data-editcp="${c.id}">Edit</button><button class="btn danger sm" data-delcp="${c.id}" ${bb.status !== 'setup' ? 'disabled' : ''}>✕</button></div></td></tr>`)}</tbody></table></div>
    </section>

    <section class="panel neon">
      <div class="panel-title"><h2>Crew routes</h2>
        <div class="row">
          <button class="btn gold sm" id="autoRoutes" ${locked() ? 'disabled' : ''}>⚄ Auto-generate (anti-collision)</button>
          <label class="check"><input type="checkbox" id="force"> allow collisions</label>
          <button class="btn sm" id="saveRoutes" ${locked() ? 'disabled' : ''}>Save routes</button>
        </div></div>
      <p class="dim">Every crew visits all ${d.checkpoints.length} checkpoints in its own order. The generator builds a Latin rectangle (never two crews at one checkpoint on the same step) and minimises shared legs so crews don't trail each other.</p>
      <div id="matrix">${routesMatrix()}</div>
      <div id="analysis">${analysisBox()}</div>
      <h3 class="h-head" style="margin:16px 0 8px">Occupancy · who is where at each step</h3>
      <div id="occ">${occupancy()}</div>
    </section>

    <section class="panel neon" id="qrSheet">
      <div class="panel-title"><h2>QR codes · print & post at each place</h2>
        <div class="row no-print">
          <button class="btn ghost sm" id="qrRegen">Make new codes</button>
          <button class="btn gold sm" id="qrPrint" ${qr ? '' : 'disabled'}>🖨 Print</button>
        </div></div>
      ${bb.checkMode === 'code' ? html`<p class="warn no-print">Check-in mode is set to cheat codes. Switch "How crews check in" to QR in the rules above to use these.</p>` : ''}
      <p class="dim no-print">One QR per place (the same for every crew). There is no QR at the finish: the last drop stops a crew's time. A scan only counts for the crew whose
        <b>current</b> drop is that place, after their NPC has given it up, so a photo of a QR is no use for skipping ahead.
        Phones open the link with their normal camera, so the address below must be the one crews' phones can reach on the event Wi-Fi.</p>
      <form id="qrForm" class="row no-print" style="gap:8px;margin-bottom:12px">
        <input class="input" name="url" list="qrUrls" value="${qr?.url || ''}" placeholder="http://192.168.x.x:3000" style="flex:1;min-width:220px" required>
        <datalist id="qrUrls">${(qr?.suggestions || []).map((u) => html`<option value="${u}">`)}</datalist>
        <button class="btn">${qr ? 'Update QR codes' : 'Show QR codes'}</button>
      </form>
      ${qr ? html`<div class="qr-grid">${qr.items.map((it) => html`<div class="qr-card ${it.kind}">
        <div class="qr-label">${it.label}</div><div class="qr-place">${it.place}</div>
        <div class="qr-img">${raw(it.svg)}</div>
        <div class="qr-code">${it.token}</div>
        <div class="qr-hint">WANTED LEVEL VI · Scan to check in at this drop</div></div>`)}</div>` : ''}
    </section>

    <section class="panel ${bb.checkMode === 'code' ? '' : 'collapsed-sheet'}" id="codeSheet">
      <div class="panel-title"><h2>Cheat-code sheet · envelope prep</h2>
        <div class="row no-print">
          <button class="btn gold sm" id="genMissing">Generate missing</button>
          <button class="btn ghost sm" id="genAll">Regenerate all</button>
          <button class="btn ghost sm" id="print">🖨 Print</button>
        </div></div>
      <p class="dim">Each crew gets its own code at every checkpoint (one labelled envelope per crew per location) so codes can't be shared. Keep this sheet secret.</p>
      <div class="table-wrap"><table class="t"><thead><tr><th>Crew</th>${codes.checkpoints.map((c) => html`<th title="${c.name}">${c.code_name} <span class="dim">${c.name.split('—')[0]}</span></th>`)}</tr></thead>
      <tbody>${codes.teams.map((t) => html`<tr><td>${crew(t.name, t.color)}</td>${codes.checkpoints.map((c) => html`<td><input class="input code-in" data-code-team="${t.teamId}" data-code-cp="${c.id}" value="${t.codes[c.id] || ''}" placeholder="${c.default_code}" aria-label="${t.name} code at ${c.code_name}"></td>`)}</tr>`)}</tbody></table></div>
    </section>
  </div>`);
  wire();
}

function wire() {
  $$('[data-char]', root).forEach((s) => s.addEventListener('change', async () => {
    try { await api.put(`/api/admin/blackbox/teams/${s.dataset.char}`, { characterId: Number(s.value) }); toast('NPC assigned', 'ok'); await load(); } catch (e) { fail(e); }
  }));
  $('#rules', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api.put('/api/admin/settings/blackbox', formData(e.target)); toast('Rules saved', 'ok'); } catch (err) { fail(err); }
  });
  $('#qrForm', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { qr = await api.get(`/api/admin/blackbox/qr?url=${encodeURIComponent(e.target.url.value.trim())}`); draw(); } catch (err) { fail(err); }
  });
  $('#qrPrint', root).addEventListener('click', () => { document.body.classList.add('print-qr'); window.addEventListener('afterprint', () => document.body.classList.remove('print-qr'), { once: true }); window.print(); });
  $('#qrRegen', root).addEventListener('click', async () => {
    if (!await confirmBox('Make new QR codes?', 'Every QR code already printed stops working. Only do this if a code leaked, then reprint and repost all of them.', { danger: true, okText: 'Make new codes' })) return;
    try { await api.post('/api/admin/blackbox/qr/regenerate', { confirm: 'NEW' }); toast('New QR codes made. Reprint them.', 'ok'); if (qr) qr = await api.get(`/api/admin/blackbox/qr?url=${encodeURIComponent(qr.url)}`); draw(); } catch (err) { fail(err); }
  });
  $('#addCp', root).addEventListener('click', () => cpEditor());
  $$('[data-editcp]', root).forEach((b) => b.addEventListener('click', () => cpEditor(d.checkpoints.find((c) => c.id === Number(b.dataset.editcp)))));
  $$('[data-delcp]', root).forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmBox('Delete checkpoint?', 'It will be removed from every route and code sheet.', { danger: true })) return;
    try { await api.del(`/api/admin/checkpoints/${b.dataset.delcp}`); await load(); } catch (e) { fail(e); }
  }));
  $('#matrix', root).addEventListener('change', async (e) => {
    const s = e.target.closest('select[data-team]'); if (!s) return;
    const seq = draft[s.dataset.team] || [];
    seq[Number(s.dataset.step)] = s.value ? Number(s.value) : null;
    draft[s.dataset.team] = seq;
    try { analysis = await api.post('/api/admin/blackbox/analyze', { sequences: d.finalists.map((f) => draft[f.teamId]) }); } catch (err) { fail(err); }
    mount($('#matrix', root), routesMatrix()); mount($('#analysis', root), analysisBox()); mount($('#occ', root), occupancy());
  });
  $('#autoRoutes', root).addEventListener('click', async () => {
    if (!await confirmBox('Regenerate all routes?', 'Current routes will be replaced with a fresh anti-collision set.')) return;
    try { await api.post('/api/admin/blackbox/routes/auto'); toast('Routes generated', 'ok'); await load(); } catch (e) { fail(e); }
  });
  $('#saveRoutes', root).addEventListener('click', async () => {
    try { await api.put('/api/admin/blackbox/routes', { routes: draft, force: $('#force', root).checked }); toast('Routes saved', 'ok'); await load(); } catch (e) { fail(e); }
  });
  const gen = async (overwrite) => {
    if (overwrite && !await confirmBox('Regenerate every code?', 'All printed envelopes would be invalid. Only do this before printing.', { danger: true })) return;
    try { const r = await api.post('/api/admin/blackbox/codes/generate', { overwrite }); toast(`${r.generated} codes generated`, 'ok'); await load(); } catch (e) { fail(e); }
  };
  $('#genMissing', root).addEventListener('click', () => gen(false));
  $('#genAll', root).addEventListener('click', () => gen(true));
  $('#print', root).addEventListener('click', () => { document.body.classList.add('print-codes'); window.print(); setTimeout(() => document.body.classList.remove('print-codes'), 500); });
  $$('[data-code-team]', root).forEach((i) => i.addEventListener('change', async () => {
    try { await api.put('/api/admin/blackbox/codes', { teamId: Number(i.dataset.codeTeam), checkpointId: Number(i.dataset.codeCp), code: i.value }); toast('Code saved', 'ok'); i.value = i.value.toUpperCase(); }
    catch (e) { fail(e); }
  }));
}

function cpEditor(c) {
  const m = modal({
    title: c ? `Checkpoint ${c.code_name}` : 'New checkpoint', wide: true,
    body: html`<form id="cpf">
      <div class="grid g3">
        <label class="field"><span>Code name</span><input class="input" name="code_name" required maxlength="20" value="${c?.code_name || ''}" placeholder="F"></label>
        <label class="field"><span>Order</span><input class="input" type="number" name="sort" value="${c?.sort ?? d.checkpoints.length + 1}"></label>
        <label class="field"><span>Fallback code</span><input class="input code-in" name="default_code" required maxlength="30" value="${c?.default_code || ''}"></label>
      </div>
      <label class="field"><span>Real location (admin only)</span><input class="input" name="name" required maxlength="120" value="${c?.name || ''}" placeholder="Library — 2nd floor"></label>
      <label class="field"><span>Revealed to the crew once they crack the NPC</span><textarea class="input" name="location_reveal" required maxlength="600">${c?.location_reveal || ''}</textarea></label>
      <label class="field"><span>Teaser the NPC may drop (vague)</span><input class="input" name="teaser" maxlength="300" value="${c?.teaser || ''}"></label>
      <label class="field"><span>Task: the NPC's price (e.g. "Tell me a story, 6 sentences, with a twist"). Tasks go by step: every crew gets the 1st checkpoint's task at its 1st drop, the 2nd's at its 2nd…, so a task never gives a place away. Empty on all = free-form persuasion.</span><textarea class="input" name="task" maxlength="600" rows="2">${c?.task || ''}</textarea></label>
      <label class="field"><span>Extra conditions (the NPC's judgement)</span><textarea class="input" name="unlock_conditions" maxlength="600">${c?.unlock_conditions || ''}</textarea></label>
      <div class="grid g3">
        <label class="field"><span>Mock-mode trigger keywords</span><input class="input" name="trigger_keywords" maxlength="300" value="${c?.trigger_keywords || ''}" placeholder="trade, deal"></label>
        <label class="field"><span>Min messages before reveal</span><input class="input" type="number" min="0" name="min_attempts" value="${c?.min_attempts ?? 2}"></label>
        <label class="field"><span>Pity reveal after (0 = never)</span><input class="input" type="number" min="0" name="pity_attempts" value="${c?.pity_attempts ?? 25}"></label>
      </div>
      <p class="dim">The LLM never sees the location or codes — it only decides when to hand over the "envelope"; the server then reveals the text above. Min-messages and pity are enforced by the server.</p>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save checkpoint</button></div>
    </form>`,
  });
  $('#cpf', m.el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      if (c) await api.put(`/api/admin/checkpoints/${c.id}`, formData(e.target)); else await api.post('/api/admin/checkpoints', formData(e.target));
      m.close(); toast('Checkpoint saved', 'ok'); await load();
    } catch (err) { fail(err); }
  });
}

export default { async render(el) { root = el; await load(); }, onEvent(type) { if (type === 'round') load().catch(() => {}); } };
