import { api, html, mount, $, $$, fail, toast, confirmBox, debounce } from '../core.js';
import { leaderboardTable } from './common.js';

let root; let lb; let ctxRef; let picked = null;

async function load() {
  lb = await api.get('/api/admin/leaderboard');
  if (!picked) picked = new Set(lb.rows.filter((r) => r.qualified).map((r) => r.teamId));
  draw();
}

function draw() {
  const isAdmin = ctxRef.session.role === 'admin';
  const projector = document.body.classList.contains('projector');
  mount(root, html`
  <section class="panel neon">
    <div class="toolbar no-print">
      <div><span class="display grad-title" style="font-size:2.4rem">Most wanted</span><div class="dim">R1 × ${lb.weights.r1} + R2 × ${lb.weights.r2} · top ${lb.qualifyCount} qualify for Project Blackbox · updates live</div></div>
      <div class="spacer"></div>
      <button class="btn ghost" id="proj">${projector ? 'Exit projector' : '⛶ Projector mode'}</button>
      ${isAdmin && !projector ? html`<button class="btn gold" id="auto">Confirm top ${lb.qualifyCount} as finalists</button>` : ''}
    </div>
    ${lb.tieAtCutoff ? html`<p class="warn">⚠ Tie on the qualification line. Use the checkboxes to pick the finalists manually (e.g. after a tie-breaker).</p>` : ''}
    ${projector ? '' : html`<input class="input no-print" data-rowfilter="tbody tr:not(.cutline)" placeholder="🔍 Find a crew…" aria-label="Find a crew on the leaderboard" style="margin-bottom:10px;max-width:360px">`}
    ${leaderboardTable(lb, { selectable: isAdmin && !projector, selected: picked })}
    ${isAdmin && !projector ? html`<div class="row" style="justify-content:flex-end;margin-top:12px"><span class="dim" id="pickCount"></span><button class="btn" id="savePick">Save selected as finalists</button></div>` : ''}
  </section>`);
  $('#proj', root).addEventListener('click', () => { document.body.classList.toggle('projector'); if (document.body.classList.contains('projector')) document.documentElement.requestFullscreen?.().catch(() => {}); else document.exitFullscreen?.().catch(() => {}); draw(); });
  const count = () => { const c = $('#pickCount', root); if (c) c.textContent = `${picked.size} selected`; };
  count();
  $$('.pick', root).forEach((c) => c.addEventListener('change', () => { if (c.checked) picked.add(Number(c.value)); else picked.delete(Number(c.value)); count(); }));
  $('#auto', root)?.addEventListener('click', async () => {
    if (!await confirmBox('Confirm finalists?', `The current top ${lb.qualifyCount} crews will be locked in for Project Blackbox. You can still change this before the final starts.`)) return;
    try { const r = await api.post('/api/admin/qualifiers/auto'); picked = new Set(r.teamIds); toast('Finalists confirmed — set up routes next', 'ok'); await load(); } catch (e) { fail(e); }
  });
  $('#savePick', root)?.addEventListener('click', async () => {
    if (picked.size !== lb.qualifyCount && !await confirmBox('Unusual number of finalists', `You selected ${picked.size} crews (rules say ${lb.qualifyCount}). Continue?`)) return;
    try { await api.post('/api/admin/qualifiers', { teamIds: [...picked] }); toast('Finalists saved', 'ok'); await load(); } catch (e) { fail(e); }
  });
}

const reload = debounce(() => load().catch(() => {}), 300);
export default {
  async render(el, ctx) { root = el; ctxRef = ctx; picked = null; await load(); return () => document.body.classList.remove('projector'); },
  onEvent(type) { if (type === 'leaderboard') reload(); },
};
