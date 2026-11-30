import { api, stars, $, html, mount, fail, formData } from './core.js';
import { setupLogos } from './logos.js';

setupLogos();
mount($('#heroStars'), stars(5, 5));

// already signed in? jump straight in
// after login, return to a QR link that was opened while signed out (only ever a /play URL on this site)
const next = (() => { const n = new URLSearchParams(location.search).get('next') || ''; return /^\/play(\?|$)/.test(n) ? n : '/play'; })();
api.get('/api/auth/me').then(({ session }) => {
  if (session?.role === 'team') location.replace(next);
  else if (session) location.replace('/admin');
}).catch(() => {});

api.get('/api/public/event').then((e) => {
  const d = new Date(e.date);
  if (!isNaN(d)) {
    $('#eventDate').textContent = `ON ${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getFullYear()).slice(2)}`;
    $('#eventWhen').textContent = `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} | ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  }
  if (e.venue) $('#eventVenue').textContent = e.venue;
  if (e.contacts?.length) mount($('#contacts'), html`Contact: ${e.contacts.map((c, i) => html`${i ? ' · ' : ''}<b>${c.name}</b> ${c.phone}`)}`);
}).catch(() => {});

function wire(form, url, dest) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button'); btn.disabled = true;
    try { await api.post(url, formData(form)); location.href = dest; } catch (err) { fail(err); btn.disabled = false; }
  });
}
wire($('#crewLogin'), '/api/auth/team', next);
wire($('#hqLogin'), '/api/auth/admin', '/admin');
