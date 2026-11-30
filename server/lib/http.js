'use strict';
// HTTP helpers: typed errors, async route wrapper, and small input validators.

class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

/** Wrap an (async) handler so thrown errors reach the error middleware. */
const h = (fn) => (req, res, next) => {
  try { Promise.resolve(fn(req, res, next)).catch(next); } catch (e) { next(e); }
};

// ---- validators: throw 400 with a clear message ----
function str(v, field, { min = 0, max = 500, required = true, trim = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required && min > 0) throw new HttpError(400, `${field} is required`);
    return '';
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw new HttpError(400, `${field} must be text`);
  let s = String(v); if (trim) s = s.trim();
  if (s.length < min) throw new HttpError(400, `${field} must be at least ${min} characters`);
  if (s.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
  return s;
}
function num(v, field, { min = -1e9, max = 1e9, int = false, required = true } = {}) {
  if ((v === undefined || v === null || v === '') && !required) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `${field} must be a number`);
  if (int && !Number.isInteger(n)) throw new HttpError(400, `${field} must be a whole number`);
  if (n < min || n > max) throw new HttpError(400, `${field} must be between ${min} and ${max}`);
  return n;
}
function oneOf(v, field, options) {
  if (!options.includes(v)) throw new HttpError(400, `${field} must be one of: ${options.join(', ')}`);
  return v;
}
function color(v, field = 'color') {
  const s = str(v, field, { required: false, max: 9 }) || '#ff3ea5';
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw new HttpError(400, `${field} must be a hex colour like #ff3ea5`);
  return s;
}
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
const id = (v, field = 'id') => num(v, field, { min: 1, int: true });

module.exports = { HttpError, h, str, num, oneOf, color, bool, id };
