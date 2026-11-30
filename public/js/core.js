// Shared front-end helpers: safe templating, API client, live stream, toasts, modals, HUD widgets.

// ---------- safe HTML templating (all interpolations escaped unless raw()) ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));
export function esc(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(esc).join('');
  if (v === null || v === undefined || v === false) return '';
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export const html = (strings, ...vals) => raw(strings.reduce((a, s, i) => a + s + (i < vals.length ? esc(vals[i]) : ''), ''));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function mount(el, content) { el.innerHTML = String(content); return el; }

// ---------- API ----------
export class ApiError extends Error { constructor(status, message, details) { super(message); this.status = status; this.details = details; } }
export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, credentials: 'same-origin', headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'Connection lost — check Wi-Fi/network.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data.details);
  return data;
}
api.get = (u) => api('GET', u); api.post = (u, b = {}) => api('POST', u, b); api.put = (u, b = {}) => api('PUT', u, b); api.del = (u) => api('DELETE', u);

// ---------- live updates (SSE with auto-reconnect + polling fallback) ----------
/**
 * Live events over SSE. The server sends an "hb" event every 20 s; if none arrives for 45 s (offline, or a tunnel/proxy
 * that buffers streams), the stream counts as down and the client polls /api/stream/poll every `pollMs`, replaying the
 * same events through the same handlers (`onReset` = reload everything once, when events may have been missed).
 */
export function stream(handlers, onStatus = () => {}, { onReset = null, pollMs = 4000 } = {}) {
  let es; let closed = false; let last = 0; let healthy = null; let pollTimer = null; let cursor = -1;
  const dispatch = (type, data) => { const fn = handlers[type]; if (fn) { try { fn(data || {}); } catch (err) { console.error(err); } } };
  const poll = async () => {
    try {
      const r = await fetch(`/api/stream/poll?since=${cursor}`, { credentials: 'same-origin' });
      if (!r.ok) return;
      const j = await r.json();
      const first = cursor < 0;
      cursor = j.seq;
      if (j.reset || first) onReset?.(); // first poll after the stream dropped: catch up on anything missed
      for (const e of j.events) dispatch(e.type, e.data);
    } catch { /* offline: try again next tick */ }
  };
  const set = (on) => {
    if (on === healthy) return;
    healthy = on; onStatus(on);
    clearInterval(pollTimer); pollTimer = null; cursor = -1;
    if (!on) { poll(); pollTimer = setInterval(() => { if (!document.hidden) poll(); }, pollMs); }
  };
  const open = () => {
    es = new EventSource('/api/stream');
    es.addEventListener('hb', () => { last = Date.now(); set(true); });
    es.onerror = () => { if (Date.now() - last > 45000) set(false); };
    for (const type of Object.keys(handlers)) es.addEventListener(type, (e) => { last = Date.now(); let d = {}; try { d = JSON.parse(e.data || '{}'); } catch { /* ignore */ } dispatch(type, d); });
  };
  open();
  setTimeout(() => { if (!last) set(false); }, 6000); // never got a heartbeat: stream is blocked, start polling
  const watch = setInterval(() => { if (last && Date.now() - last > 45000) set(false); }, 5000);
  return { close() { closed = true; es?.close(); clearInterval(pollTimer); clearInterval(watch); }, get closed() { return closed; }, get live() { return !!healthy; } };
}

/** Debounce a function (used so bursts of live events trigger one refresh). */
export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ---------- toasts ----------
export function toast(message, kind = '') {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.append(box); }
  const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = message;
  box.append(t); setTimeout(() => t.remove(), kind === 'bad' ? 5200 : 3400);
}
export const fail = (e) => toast(e?.message || String(e), 'bad');

// ---------- modal ----------
/** Opens a modal. `body` is html; returns {el, close}. Elements with [data-close] close it. */
export function modal({ title, body, wide = false, onClose }) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = String(html`<div class="panel neon modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="panel-title"><h2>${title}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>${body}</div>`);
  const close = () => { bg.remove(); document.removeEventListener('keydown', key); onClose?.(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', key);
  document.body.append(bg);
  bg.querySelector('input, select, textarea')?.focus();
  return { el: bg, close };
}
export function confirmBox(title, message, { danger = false, okText = 'Confirm' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title, body: html`<p class="muted">${message}</p><div class="row" style="justify-content:flex-end"><button class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? 'danger' : ''}" data-ok>${okText}</button></div>`,
      onClose: () => { if (!done) resolve(false); },
    });
    m.el.querySelector('[data-ok]').addEventListener('click', () => { done = true; m.close(); resolve(true); });
  });
}
/** Serialize a form into an object (checkboxes → boolean, number inputs → number). */
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'number') o[el.name] = el.value === '' ? '' : Number(el.value);
    else o[el.name] = el.value;
  }
  return o;
}

// ---------- HUD widgets ----------
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="s-fill" d="M12 2.2l2.9 6.3 6.9.7-5.2 4.6 1.5 6.8L12 17.1 5.9 20.6l1.5-6.8L2.2 9.2l6.9-.7z"/></svg>';
/** Wanted-level stars: `filled` of `total`, optionally blinking the next one. */
export function stars(filled, total = 5, { blink = false } = {}) {
  let s = '';
  for (let i = 0; i < total; i++) s += `<span class="star ${i < filled ? 'on' : ''} ${blink && i === filled ? 'current' : ''}">${STAR}</span>`;
  return raw(`<span class="stars" role="img" aria-label="${filled} of ${total}">${s}</span>`);
}
export const crew = (name, color) => html`<span class="crew"><span class="dot" style="color:${color};background:${color}"></span>${name}</span>`;

export function banner(big, sub, { bad = false } = {}) {
  const b = document.createElement('div'); b.className = `banner ${bad ? 'bad' : ''}`;
  b.innerHTML = String(html`<div class="inner"><div class="big ${bad ? '' : 'grad-title'}">${big}</div>${sub ? html`<div class="sub">${sub}</div>` : ''}</div>`);
  document.body.append(b); setTimeout(() => b.remove(), 2900);
}

// ---------- formatting ----------
export function fmtTime(iso) { if (!iso) return '—'; const d = new Date(iso); return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); }
export function fmtDateTime(iso) { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
export function fmtDur(ms) {
  if (ms === null || ms === undefined || ms < 0) return '—';
  const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(r).padStart(2, '0')}`;
}
export const ROUND_NAMES = { registration: 'Registration', round1: 'R1 · Mission Mayhem', round2: 'R2 · Grand Theft Auto', round3: 'R3 · Project Blackbox', complete: 'Event complete' };
export function fmtPts(n) { return Number.isInteger(n) ? String(n) : Number(n).toFixed(2); }
export function fmtBytes(n) { if (!n && n !== 0) return ''; return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`; }
