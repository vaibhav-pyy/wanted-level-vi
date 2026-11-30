// Admin SPA shell: auth check, role-aware navigation, hash router, live event fan-out.
import { api, html, $, mount, stream, fail, debounce, ROUND_NAMES } from '../core.js';
import { initSearch } from './search.js';

const ROUTES = [
  { group: 'Command' },
  { id: 'dashboard', label: 'Dashboard', ic: '◉', roles: ['admin', 'judge'], load: () => import('./dashboard.js') },
  { id: 'teams', label: 'Crews', ic: '👥', roles: ['admin'], load: () => import('./teams.js') },
  { group: 'Rounds' },
  { id: 'round1', label: 'R1 · Mission Mayhem', ic: '🚓', roles: ['admin', 'judge'], load: () => import('./round1.js') },
  { id: 'round2', label: 'R2 · Grand Theft Auto', ic: '🧍', roles: ['admin', 'judge'], load: () => import('./round2.js') },
  { id: 'leaderboard', label: 'Leaderboard', ic: '🏆', roles: ['admin', 'judge'], load: () => import('./leaderboard.js') },
  { group: 'Project Blackbox' },
  { id: 'bb-setup', label: 'Final setup', ic: '🗺', roles: ['admin'], load: () => import('./bb-setup.js') },
  { id: 'bb-live', label: 'Live monitor', ic: '📡', roles: ['admin'], load: () => import('./bb-live.js'), live: true },
  { id: 'llm', label: 'NPCs & LLM', ic: '🤖', roles: ['admin'], load: () => import('./llm.js') },
  { group: 'System' },
  { id: 'settings', label: 'Settings', ic: '⚙', roles: ['admin'], load: () => import('./settings.js') },
];

const ctx = { session: null, view: null, cleanup: null, bbStatus: 'setup' };

async function boot() {
  const { session } = await api.get('/api/auth/me').catch(() => ({ session: null }));
  if (!session || !['admin', 'judge'].includes(session.role)) { location.replace('/'); return; }
  ctx.session = session;
  mount($('#who'), html`Signed in as <b>${session.name}</b><br><span class="badge ${session.role === 'admin' ? 'pink' : 'info'}">${session.role}</span>`);
  renderNav();
  window.addEventListener('hashchange', route);
  await refreshChips();
  await route();
  $('#loading').classList.add('done');
  stream({
    activity: (d) => ctx.view?.onEvent?.('activity', d),
    feedback: (d) => ctx.view?.onEvent?.('feedback', d),
    leaderboard: (d) => ctx.view?.onEvent?.('leaderboard', d),
    round1: (d) => ctx.view?.onEvent?.('round1', d),
    round2: (d) => ctx.view?.onEvent?.('round2', d),
    blackbox: (d) => { chipsSoon(); ctx.view?.onEvent?.('blackbox', d); },
    final: (d) => ctx.view?.onEvent?.('blackbox', d),
    round: async (d) => { await refreshChips(); ctx.view?.onEvent?.('round', d); },
    redalert: (d) => { toast('🚨 RED ALERT: every crew now has its full route', 'bad'); ctx.view?.onEvent?.('blackbox', d); },
  }, (on) => $('#conn').classList.toggle('on', on), {
    // live events blocked (e.g. a free tunnel): the same events are polled; after a gap, refresh the open page once
    onReset: () => { refreshChips(); for (const t of ['blackbox', 'leaderboard', 'round1', 'round2']) ctx.view?.onEvent?.(t, {}); },
  });
}

function renderNav() {
  mount($('#nav'), html`${ROUTES.map((r) => {
    if (r.group) return html`<div class="group">${r.group}</div>`;
    if (!r.roles.includes(ctx.session.role)) return '';
    return html`<a href="#/${r.id}" data-id="${r.id}"><span class="ic">${r.ic}</span>${r.label}${r.live ? html`<span class="live-dot hidden" id="navLive"></span>` : ''}</a>`;
  })}`);
}

const chipsSoon = debounce(() => refreshChips(), 1500);
async function refreshChips() {
  try {
    const s = await api.get('/api/admin/settings');
    ctx.bbStatus = s.blackbox.status;
    $('#roundChip').textContent = ROUND_NAMES[s.event.currentRound] || s.event.currentRound;
    const bb = $('#bbChip');
    bb.textContent = `Blackbox: ${s.blackbox.status}`;
    bb.className = `badge ${s.blackbox.status === 'live' ? 'bad' : s.blackbox.status === 'paused' ? 'gold' : ''}`;
    $('#navLive')?.classList.toggle('hidden', s.blackbox.status !== 'live');
  } catch { /* ignore */ }
}

async function route() {
  const id = (location.hash.replace(/^#\/?/, '') || 'dashboard').split('?')[0];
  const r = ROUTES.find((x) => x.id === id && x.roles?.includes(ctx.session.role)) || ROUTES.find((x) => x.id === 'dashboard');
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.id === r.id));
  $('#pageTitle').textContent = r.label;
  document.title = `${r.label} · WLVI HQ`;
  $('#side').classList.remove('open');
  try { ctx.cleanup?.(); } catch { /* ignore */ }
  ctx.cleanup = null; ctx.view = null;
  const root = $('#view');
  mount(root, html`<div class="empty">Loading…</div>`);
  try {
    const mod = await r.load();
    ctx.view = mod.default;
    ctx.cleanup = await ctx.view.render(root, ctx) || null;
  } catch (e) { fail(e); mount(root, html`<div class="panel empty">Could not load this page: ${e.message}</div>`); }
}

$('#logout').addEventListener('click', async () => { await api.post('/api/auth/logout').catch(() => {}); location.replace('/'); });
$('#menuBtn').addEventListener('click', () => $('#side').classList.toggle('open'));
initSearch();
boot();

export { ctx };
