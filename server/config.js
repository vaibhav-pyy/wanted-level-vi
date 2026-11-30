'use strict';
// Central configuration. Everything here can be overridden with environment variables
// (see .env.example). Event content — teams, checkpoints, codes, characters, scoring —
// lives in the database and is edited from the Admin Panel, not here.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Minimal .env loader (avoids an extra dependency)
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// Session-signing secret: env var, else a random one persisted in data/ so sessions survive restarts.
function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(DATA_DIR, '.session-secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}

module.exports = {
  PORT: Number(process.env.PORT || 3000),
  HOST: process.env.HOST || '0.0.0.0',
  DATA_DIR,
  DB_FILE: process.env.DB_FILE || path.join(DATA_DIR, 'wanted-level-6.db'),
  SESSION_SECRET: loadSecret(),
  SESSION_HOURS: Number(process.env.SESSION_HOURS || 12),
  SECURE_COOKIES: process.env.SECURE_COOKIES === 'true',
  // Default admin created on first run (change the password from the admin panel / env!)
  ADMIN_USERNAME: process.env.ADMIN_USERNAME || 'admin',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'wanted6admin',
  // Optional LLM bootstrap — can also be configured from the Admin Panel at runtime.
  LLM_PROVIDER: process.env.LLM_PROVIDER || '',
  LLM_API_KEY: process.env.LLM_API_KEY || '',
  LLM_MODEL: process.env.LLM_MODEL || '',
  LLM_BASE_URL: process.env.LLM_BASE_URL || '',
};
