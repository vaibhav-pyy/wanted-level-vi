'use strict';
const express = require('express');
const db = require('../db/db');
const { h, str, HttpError } = require('../lib/http');
const { verifySecret, setSessionCookie, clearSessionCookie } = require('../lib/auth');
const activity = require('../lib/activity');

const r = express.Router();
// Only *failed* logins count (12 per minute per IP), so a busy venue of crews signing in correctly is never
// throttled, while guessing Pass IDs/PINs/passwords is.
const failures = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of failures) if (v.reset < t) failures.delete(k); }, 60_000).unref();
function loginLimiter(req, res, next) {
  const f = failures.get(req.ip);
  if (f && f.reset > Date.now() && f.n >= 12) return next(new HttpError(429, 'Too many failed login attempts. Wait a minute.'));
  res.on('finish', () => {
    if (res.statusCode !== 401) return;
    let x = failures.get(req.ip); const t = Date.now();
    if (!x || x.reset < t) { x = { n: 0, reset: t + 60_000 }; failures.set(req.ip, x); }
    x.n++;
  });
  next();
}

r.post('/admin', loginLimiter, h((req, res) => {
  const username = str(req.body.username, 'Username', { min: 1, max: 60 });
  const password = str(req.body.password, 'Password', { min: 1, max: 200, trim: false });
  const u = db.get('SELECT * FROM users WHERE username = ?', username);
  if (!u || !verifySecret(password, u.password_hash)) throw new HttpError(401, 'Wrong username or password');
  setSessionCookie(res, { role: u.role, id: u.id, name: u.display_name || u.username });
  res.json({ role: u.role, name: u.display_name || u.username });
}));

// Crew login: username = crew (team) name, password = the Pass ID from the registration form.
// Crews created by hand (no Pass ID) sign in with their crew code or name + the PIN HQ gave them;
// the PIN also works for imported crews as an HQ-issued fallback. Old {code, pin} bodies still work.
const normPass = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
r.post('/team', loginLimiter, h((req, res) => {
  const username = str(req.body.username ?? req.body.code, 'Crew name', { min: 1, max: 60 });
  const password = str(req.body.password ?? req.body.pin, 'Password', { min: 1, max: 40 });
  const candidates = db.all('SELECT * FROM teams WHERE name = ? COLLATE NOCASE OR login_code = ? COLLATE NOCASE ORDER BY (name = ? COLLATE NOCASE) DESC',
    username, username, username);
  const t = candidates.find((x) => (x.pass_id && normPass(password) && normPass(x.pass_id) === normPass(password)) || verifySecret(password, x.pin_hash));
  if (!t) throw new HttpError(401, 'Unknown crew name or wrong password');
  if (t.status === 'disqualified') throw new HttpError(403, 'This crew has been disqualified. Contact the organisers.');
  setSessionCookie(res, { role: 'team', id: t.id, name: t.name });
  activity.log('login', t.id, `${t.name} signed in`);
  res.json({ role: 'team', name: t.name });
}));

r.post('/logout', (req, res) => { clearSessionCookie(res); res.json({ ok: true }); });

r.get('/me', (req, res) => res.json({ session: req.session ? { role: req.session.role, id: req.session.id, name: req.session.name } : null }));

module.exports = r;
