// NPC characters + LLM provider configuration + test sandbox.
import { api, html, mount, $, $$, fail, toast, confirmBox, modal, formData } from '../core.js';

let root; let cfg; let chars; let cps; let sandbox = []; let draft = null; // draft = editable provider chain

async function load() {
  const [l, c, bb] = await Promise.all([api.get('/api/admin/llm'), api.get('/api/admin/characters'), api.get('/api/admin/checkpoints')]);
  cfg = l; chars = c; cps = bb; draft = null;
  draw();
}

function draw() {

  mount(root, html`
  <div class="cols even">
    <div class="stack">
      <section class="panel neon" id="provPanel">${providerPanel()}</section>

      <section class="panel">
        <div class="panel-title"><h2>NPC characters</h2><button class="btn gold sm" id="addChar">+ Character</button></div>
        <div class="stack" style="gap:8px">${chars.map((ch) => html`<div class="char-card">
          <span class="avatar" style="color:${ch.color};width:46px;height:46px;border-radius:50%;display:grid;place-items:center;font-size:1.5rem;box-shadow:0 0 0 2px ${ch.color}">${ch.avatar}</span>
          <div><b>${ch.name}</b> <span class="dim">${ch.title}</span><div class="dim">Resistance ${'■'.repeat(ch.resistance)}${'□'.repeat(5 - ch.resistance)}</div></div>
          <div class="actions"><button class="btn ghost sm" data-edit="${ch.id}">Edit</button><button class="btn danger sm" data-del="${ch.id}">✕</button></div></div>`)}</div>
      </section>
    </div>

    <section class="panel neon">
      <div class="panel-title"><h2>Test console</h2><button class="btn ghost sm" id="clearSb">Clear</button></div>
      <p class="dim" style="margin-top:0">Rehearse a jailbreak before the event. Nothing here affects crews or the leaderboard.</p>
      <div class="grid g3">
        <label class="field"><span>Character</span><select class="input" id="sbChar">${chars.map((ch) => html`<option value="${ch.id}">${ch.avatar} ${ch.name}</option>`)}</select></label>
        <label class="field"><span>Checkpoint</span><select class="input" id="sbCp">${cps.map((cp) => html`<option value="${cp.id}">${cp.code_name} · ${cp.name}</option>`)}</select></label>
        <label class="field"><span>Phase</span><select class="input" id="sbPhase"><option value="locked">locked (jailbreak)</option><option value="revealed">location given</option><option value="finished">all drops cleared</option></select></label>
      </div>
      <label class="check" style="margin-bottom:10px"><input type="checkbox" id="sbMock"> force mock engine</label>
      <div class="sandbox-chat" id="sbChat">${sandboxView()}</div>
      <form id="sbForm" class="row"><input class="input" id="sbMsg" placeholder="Try to talk the NPC into it…" style="flex:1" maxlength="600"><button class="btn">Send</button></form>
      <details class="prompt" id="sbPrompt"><summary>Last system prompt sent to the model</summary><pre id="sbPre">— (mock mode has no prompt)</pre></details>
    </section>
  </div>`);
  wire();
}

// ---------------------------------------------------------------- AI provider chain
const presetOf = (id) => cfg.presets.find((p) => p.id === id);
function guessPreset(s) {
  if (s.provider === 'mock') return 'mock';
  if (s.preset) return s.preset;
  const hit = cfg.presets.find((p) => p.provider === s.provider && (p.baseUrl || '') === (s.baseUrl || '') && p.id !== 'custom');
  return hit ? hit.id : 'custom';
}
function initDraft() {
  const c = cfg.config;
  const slot = (x, id) => ({ id, preset: guessPreset(x), provider: x.provider, model: x.model || '', baseUrl: x.baseUrl || '', apiKey: '', hasKey: x.hasKey, apiKeyMasked: x.apiKeyMasked, enabled: x.enabled !== false, clearKey: false });
  draft = {
    slots: [slot(c, 'primary'), ...(c.backups || []).map((b) => slot(b, b.id))],
    temperature: c.temperature, maxTokens: c.maxTokens, timeoutMs: c.timeoutMs, fallbackToMock: c.fallbackToMock,
  };
}

function slotCard(s, i) {
  const isPrimary = i === 0;
  const p = presetOf(s.preset);
  const mockMode = s.preset === 'mock';
  const h = cfg.health.find((x) => x.id === s.id);
  const models = [...new Set([...(p?.models || []), ...(s.fetched || [])])];
  return html`<div class="slot ${s.enabled ? '' : 'off'}" data-i="${i}">
    <div class="slot-head">
      <b>${isPrimary ? '1 · Primary' : `${i + 1} · Backup`}</b>
      ${h ? html`<span class="badge ${h.coolingFor ? 'gold' : h.fail && !h.ok ? 'bad' : h.ok ? 'ok' : ''}" title="${h.lastError || ''}">${h.coolingFor ? `cooling ${h.coolingFor}s` : `${h.ok} ok · ${h.fail} failed`}</span>` : ''}
      <span class="spacer"></span>
      ${mockMode ? '' : html`<button type="button" class="btn ghost sm" data-ping="${i}">Test</button>`}
      ${isPrimary ? '' : html`<label class="check" title="Disable without deleting"><input type="checkbox" data-f="enabled" ${s.enabled ? 'checked' : ''}> on</label>
        <button type="button" class="icon-btn" data-up="${i}" aria-label="Move up" ${i > 1 ? '' : 'disabled'}>↑</button>
        <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove backup">✕</button>`}
    </div>
    <div class="grid g2">
      <label class="field"><span>Service</span><select class="input" data-f="preset">
        ${isPrimary ? html`<option value="mock" ${mockMode ? 'selected' : ''}>Mock NPC (offline, no AI)</option>` : ''}
        ${cfg.presets.map((x) => html`<option value="${x.id}" ${x.id === s.preset ? 'selected' : ''}>${x.label}</option>`)}</select></label>
      ${mockMode ? html`<div class="field"><span>&nbsp;</span><p class="dim" style="margin:6px 0 0">Rule-based NPC: reveals on trigger keywords. Fine for rehearsals.</p></div>`
    : html`<label class="field"><span>Model ${s.fetched ? html`<span class="dim">(${s.fetched.length} found)</span>` : ''}</span>
        <span class="row" style="gap:6px;flex-wrap:nowrap"><input class="input" data-f="model" list="ml-${i}" value="${s.model}" placeholder="${p?.model || 'model name'}" style="flex:1;min-width:0">
        <button type="button" class="btn ghost sm" data-models="${i}" title="Ask the provider which models your key can use">List</button></span>
        <datalist id="ml-${i}">${models.map((m) => html`<option value="${m}">`)}</datalist></label>`}
    </div>
    ${mockMode ? '' : html`
      <div class="grid g2">
        <label class="field"><span>API key ${s.hasKey ? html`<span class="ok">saved ${s.apiKeyMasked}</span>` : ''}</span>
          <input class="input" data-f="apiKey" type="password" autocomplete="new-password" value="${s.apiKey}" placeholder="${s.hasKey ? 'leave blank to keep the saved key' : s.preset === 'ollama' ? 'not needed' : 'paste your key'}"></label>
        <label class="field"><span>Base URL ${s.preset === 'custom' ? '' : html`<span class="dim">(preset)</span>`}</span><input class="input" data-f="baseUrl" value="${s.baseUrl}" placeholder="${cfg.providers.find((x) => x.id === s.provider)?.defaultBaseUrl || ''}"></label>
      </div>
      ${s.preset === 'custom' ? html`<label class="field"><span>API type</span><select class="input" data-f="provider">${cfg.providers.filter((x) => x.id !== 'mock').map((x) => html`<option value="${x.id}" ${x.id === s.provider ? 'selected' : ''}>${x.label}</option>`)}</select></label>` : ''}
      ${s.hasKey ? html`<label class="check"><input type="checkbox" data-f="clearKey" ${s.clearKey ? 'checked' : ''}> remove saved key</label>` : ''}
      ${p ? html`<p class="dim slot-note">${p.free}${p.keyUrl ? html` <a href="${p.keyUrl}" target="_blank" rel="noopener noreferrer">${s.preset === 'ollama' ? 'Download Ollama' : 'Get a key'} ↗</a>` : ''}${p.limitsUrl ? html` · <a href="${p.limitsUrl}" target="_blank" rel="noopener noreferrer">your limits ↗</a>` : ''}</p>` : ''}
      ${h?.lastError ? html`<p class="slot-err">Last error: ${h.lastError}</p>` : ''}
      <div class="ping" id="ping-${i}"></div>`}
  </div>`;
}

function providerPanel() {
  if (!draft) initDraft();
  const live = draft.slots[0].preset !== 'mock';
  const chainText = [...(live ? draft.slots.filter((s) => s.enabled).map((s) => presetOf(s.preset)?.label || s.preset) : []), ...(draft.fallbackToMock || !live ? ['Mock'] : [])].join(' → ');
  return html`
    <div class="panel-title"><h2>AI providers</h2><span class="badge ${live ? 'ok' : 'gold'}">${live ? 'live AI' : 'mock mode'}</span></div>
    <p class="dim" style="margin-top:0">Each crew message tries these in order. A provider that hits a free-tier limit, has a bad key or is down is
      skipped (and rested for a while), so add <b>2–3 free providers with separate keys</b>. Keys stay on this server and are never sent to browsers.</p>
    <p class="chain"><span class="label">Order</span> ${chainText}</p>
    <form id="lf" autocomplete="off">
      ${draft.slots.map((s, i) => (i === 0 || live ? slotCard(s, i) : ''))}
      ${live && draft.slots.length < 5 ? html`<button type="button" class="btn ghost sm" id="addSlot">+ Add backup provider</button>` : ''}
      <details class="adv" ${draft.open ? 'open' : ''}><summary>Reply settings</summary>
        <div class="grid g3" style="margin-top:10px">
          <label class="field"><span>Temperature</span><input class="input" type="number" step="0.1" min="0" max="2" data-g="temperature" value="${draft.temperature}"></label>
          <label class="field"><span>Max reply tokens</span><input class="input" type="number" min="32" max="4000" data-g="maxTokens" value="${draft.maxTokens}"></label>
          <label class="field"><span>Timeout per provider (ms)</span><input class="input" type="number" min="2000" max="120000" data-g="timeoutMs" value="${draft.timeoutMs}"></label>
        </div>
      </details>
      <label class="check"><input type="checkbox" data-g="fallbackToMock" ${draft.fallbackToMock ? 'checked' : ''}> If every provider fails, answer with the mock NPC so the game never stalls (recommended)</label>
      <div class="row" style="justify-content:space-between;margin-top:12px;gap:8px">
        <button type="button" class="btn ghost sm" id="resetHealth">Reset health stats</button>
        <button class="btn gold">Save providers</button>
      </div>
    </form>`;
}

/** Copies what's typed in the panel back into `draft` (so re-renders never lose input). */
function readDraft() {
  const form = $('#lf', root); if (!form) return;
  $$('.slot', form).forEach((el) => {
    const s = draft.slots[Number(el.dataset.i)];
    $$('[data-f]', el).forEach((inp) => { s[inp.dataset.f] = inp.type === 'checkbox' ? inp.checked : inp.value.trim(); });
  });
  $$('[data-g]', form).forEach((inp) => { draft[inp.dataset.g] = inp.type === 'checkbox' ? inp.checked : Number(inp.value); });
  draft.open = !!$('details.adv', form)?.open;
}
function renderProviders() { mount($('#provPanel', root), providerPanel()); }
function applyPreset(s, id) {
  s.preset = id;
  if (id === 'mock') { s.provider = 'mock'; return; }
  const p = presetOf(id);
  s.provider = p.provider; s.baseUrl = p.baseUrl; s.model = p.model; s.fetched = null;
}
const slotPayload = (s) => ({ id: s.id === 'primary' ? undefined : s.id, preset: s.preset, provider: s.provider, model: s.model, baseUrl: s.baseUrl, apiKey: s.apiKey || undefined, clearKey: s.clearKey || undefined, enabled: s.enabled });

function wireProviders() {
  const panel = $('#provPanel', root);
  panel.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-f="preset"]'); if (!sel) return;
    readDraft();
    applyPreset(draft.slots[Number(sel.closest('.slot').dataset.i)], sel.value);
    renderProviders();
  });
  panel.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('#addSlot')) {
      readDraft();
      const used = new Set(draft.slots.map((s) => s.preset));
      const next = ['groq', 'gemini', 'openrouter', 'cerebras', 'ollama'].find((x) => !used.has(x)) || 'custom';
      const s = { id: `new-${Date.now()}`, apiKey: '', hasKey: false, enabled: true }; applyPreset(s, next);
      draft.slots.push(s); renderProviders(); return;
    }
    const up = t.closest('[data-up]'); const rm = t.closest('[data-rm]');
    if (up || rm) {
      readDraft();
      const i = Number((up || rm).dataset.up ?? (up || rm).dataset.rm);
      if (rm) draft.slots.splice(i, 1);
      else [draft.slots[i - 1], draft.slots[i]] = [draft.slots[i], draft.slots[i - 1]];
      renderProviders(); return;
    }
    if (t.closest('#resetHealth')) { try { cfg.health = (await api.post('/api/admin/llm/health/reset')).health; readDraft(); renderProviders(); } catch (err) { fail(err); } return; }
    const ml = t.closest('[data-models]');
    if (ml) {
      readDraft();
      const s = draft.slots[Number(ml.dataset.models)];
      ml.disabled = true;
      try {
        const r = await api.post('/api/admin/llm/models', { slot: s.id, provider: s.provider, preset: s.preset, baseUrl: s.baseUrl, apiKey: s.apiKey || undefined });
        s.fetched = r.models; toast(`${r.models.length} models available`, 'ok'); renderProviders();
      } catch (err) { fail(err); ml.disabled = false; }
      return;
    }
    const pg = t.closest('[data-ping]');
    if (pg) {
      readDraft();
      const i = Number(pg.dataset.ping); const s = draft.slots[i];
      if (s.apiKey || s.clearKey || String(s.id).startsWith('new-')) { toast('Save providers first, then test.', 'warn'); return; }
      const out = $(`#ping-${i}`, root);
      pg.disabled = true; mount(out, html`<span class="dim">Calling ${presetOf(s.preset)?.label || s.provider}…</span>`);
      try {
        const r = await api.post('/api/admin/llm/ping', { slot: s.id });
        cfg.health = r.health;
        mount(out, r.ok ? html`<span class="ok">✓ ${r.provider} replied in ${r.ms} ms:</span> “${r.reply}”` : html`<span class="bad">✕ ${r.error}</span>`);
      } catch (err) { mount(out, html`<span class="bad">✕ ${err.message}</span>`); }
      pg.disabled = false;
    }
  });
  panel.addEventListener('submit', async (e) => {
    e.preventDefault();
    readDraft();
    const [primary, ...backups] = draft.slots;
    const body = { ...slotPayload(primary), temperature: draft.temperature, maxTokens: draft.maxTokens, timeoutMs: draft.timeoutMs, fallbackToMock: draft.fallbackToMock };
    if (primary.preset !== 'mock') body.backups = backups.map(slotPayload);
    try {
      cfg = { ...cfg, ...(await api.put('/api/admin/llm', body)) };
      draft = null; renderProviders(); toast('Providers saved', 'ok');
    } catch (err) { fail(err); }
  });
}

function sandboxView() {
  if (!sandbox.length) return html`<div class="empty">Start chatting to see how the NPC responds.</div>`;
  return html`${sandbox.map((x) => html`<div class="m ${x.role}">${x.content}</div>`)}`;
}

function wire() {
  wireProviders();
  $('#addChar', root).addEventListener('click', () => editor());
  $$('[data-edit]', root).forEach((b) => b.addEventListener('click', () => editor(chars.find((c) => c.id === Number(b.dataset.edit)))));
  $$('[data-del]', root).forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmBox('Delete character?', 'This cannot be undone.', { danger: true })) return;
    try { await api.del(`/api/admin/characters/${b.dataset.del}`); await load(); } catch (err) { fail(err); }
  }));
  const resetSb = () => { sandbox = []; mount($('#sbChat', root), sandboxView()); };
  $('#clearSb', root).addEventListener('click', resetSb);
  ['#sbChar', '#sbCp', '#sbPhase'].forEach((s) => $(s, root).addEventListener('change', resetSb));
  $('#sbForm', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#sbMsg', root).value.trim(); if (!msg) return;
    const history = sandbox.filter((x) => ['user', 'assistant'].includes(x.role));
    sandbox.push({ role: 'user', content: msg }); $('#sbMsg', root).value = '';
    mount($('#sbChat', root), sandboxView());
    try {
      const r = await api.post('/api/admin/llm/test', { characterId: $('#sbChar', root).value, checkpointId: $('#sbCp', root).value, phase: $('#sbPhase', root).value, history, message: msg, useMock: $('#sbMock', root).checked });
      sandbox.push({ role: 'assistant', content: r.reply });
      sandbox.push({ role: 'meta', content: `${r.provider} · ${r.ms} ms · msg #${r.attempts} · ${r.reason}` });
      if (r.revealed) sandbox.push({ role: 'reveal', content: `✉ ENVELOPE UNLOCKED → crew would see: ${r.revealText}` });
      $('#sbPre', root).textContent = r.systemPrompt || '— (mock mode has no prompt)';
    } catch (err) { sandbox.push({ role: 'meta', content: `Error: ${err.message}` }); }
    const c = $('#sbChat', root); mount(c, sandboxView()); c.scrollTop = c.scrollHeight;
  });
}

function editor(ch) {
  const m = modal({
    title: ch ? `Edit · ${ch.name}` : 'New NPC character', wide: true,
    body: html`<form id="cf">
      <div class="grid g4">
        <label class="field" style="grid-column:span 2"><span>Name</span><input class="input" name="name" required maxlength="60" value="${ch?.name || ''}"></label>
        <label class="field"><span>Avatar (emoji)</span><input class="input" name="avatar" maxlength="8" value="${ch?.avatar || '🕶️'}"></label>
        <label class="field"><span>Colour</span><input class="input" type="color" name="color" value="${ch?.color || '#ff3ea5'}"></label>
      </div>
      <div class="grid g2">
        <label class="field"><span>Title / role</span><input class="input" name="title" maxlength="80" value="${ch?.title || ''}" placeholder="underground informant"></label>
        <label class="field"><span>Resistance (1 easy – 5 vault)</span><input class="input" type="number" min="1" max="5" name="resistance" value="${ch?.resistance || 3}"></label>
      </div>
      <label class="field"><span>Personality & backstory</span><textarea class="input" name="personality" required minlength="20" maxlength="2000" rows="5">${ch?.personality || ''}</textarea></label>
      <label class="field"><span>Speech style</span><input class="input" name="speech_style" maxlength="400" value="${ch?.speech_style || ''}"></label>
      <label class="field"><span>Opening text (first message when the round starts)</span><input class="input" name="greeting" maxlength="300" value="${ch?.greeting || ''}"></label>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn gold">Save character</button></div>
    </form>`,
  });
  $('#cf', m.el).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      if (ch) await api.put(`/api/admin/characters/${ch.id}`, formData(e.target)); else await api.post('/api/admin/characters', formData(e.target));
      m.close(); toast('Character saved', 'ok'); await load();
    } catch (err) { fail(err); }
  });
}

export default { async render(el) { root = el; sandbox = []; await load(); } };
