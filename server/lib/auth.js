'use strict';
// Password hashing (scrypt) + signed, HttpOnly session cookies + role guards.
const crypto = require('node:crypto');
const config = require('../config');
const { HttpError } = require('./http');

const COOKIE = 'wl6_session';

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifySecret(secret, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(secret), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', config.SESSION_SECRET).update(data).digest('base64url');

/** session = { role: 'admin'|'judge'|'team', id, name } */
function issueToken(session) {
  const payload = b64(JSON.stringify({ ...session, exp: Date.now() + config.SESSION_HOURS * 3600e3 }));
  return `${payload}.${sign(payload)}`;
}

function readToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const good = sign(payload);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return s.exp > Date.now() ? s : null;
  } catch { return null; }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setSessionCookie(res, session) {
  res.cookie(COOKIE, issueToken(session), {
    httpOnly: true, sameSite: 'strict', secure: config.SECURE_COOKIES,
    maxAge: config.SESSION_HOURS * 3600e3, path: '/',
  });
}
function clearSessionCookie(res) { res.clearCookie(COOKIE, { path: '/' }); }

/** Attaches req.session (or null) on every request. */
function sessionMiddleware(req, _res, next) {
  req.session = readToken(parseCookies(req.headers.cookie)[COOKIE]);
  next();
}

/** Guard: allow only the listed roles. */
function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.session) return next(new HttpError(401, 'Not signed in'));
    if (!roles.includes(req.session.role)) return next(new HttpError(403, 'Access denied for this role'));
    next();
  };
}

/** Simple in-memory fixed-window rate limiter. */
function rateLimit({ windowMs, max, key = (req) => req.ip, message = 'Too many requests — slow down.' }) {
  const hits = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.reset < t) hits.delete(k); }, windowMs).unref();
  return (req, _res, next) => {
    const k = key(req); const t = Date.now();
    let h = hits.get(k);
    if (!h || h.reset < t) { h = { count: 0, reset: t + windowMs }; hits.set(k, h); }
    if (++h.count > max) return next(new HttpError(429, message));
    next();
  };
}

module.exports = {
  hashSecret, verifySecret, issueToken, readToken, setSessionCookie, clearSessionCookie,
  sessionMiddleware, requireRole, rateLimit,
};
