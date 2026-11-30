'use strict';
const path = require('node:path');
const os = require('node:os');
const express = require('express');
const config = require('./config');
const db = require('./db/db');
const seed = require('./db/seed');
const events = require('./lib/events');
const { sessionMiddleware, requireRole } = require('./lib/auth');
const { HttpError } = require('./lib/http');
const settings = require('./services/settings');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; script-src 'self'; frame-ancestors 'none'");
    next();
  });
  app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // Registration CSV uploads can be larger than ordinary API calls; only signed-in admins get the bigger limit
  // (body-parser skips bodies that are already parsed, so the global 100kb parser below leaves this one alone).
  app.use('/api/admin/teams/import', sessionMiddleware, requireRole('admin'), express.json({ limit: '3mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(sessionMiddleware);

  // ---- API
  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/admin', require('./routes/admin'));
  const teamRoutes = require('./routes/team');
  app.use('/api/team', teamRoutes);
  app.get('/api/public/event', (req, res) => {
    const e = settings.get('event');
    res.json({ name: e.name, organizer: e.organizer, date: e.date, venue: e.venue, currentRound: e.currentRound, contacts: e.contacts });
  });
  app.get('/api/stream', requireRole('admin', 'judge', 'team'), teamRoutes.activeCrew, (req, res) => {
    const s = req.session;
    events.subscribe(res, s.role === 'team' ? ['public', `team:${s.id}`] : ['admin', 'public']);
  });
  // Fallback for networks that block streaming: the same events, fetched with ?since=<seq>.
  app.get('/api/stream/poll', requireRole('admin', 'judge', 'team'), teamRoutes.activeCrew, (req, res) => {
    const s = req.session;
    res.json(events.since(req.query.since ?? -1, s.role === 'team' ? ['public', `team:${s.id}`] : ['admin', 'public']));
  });
  app.use('/api', (req, res, next) => next(new HttpError(404, 'Unknown API route')));

  // ---- pages
  const pub = path.join(__dirname, '..', 'public');
  // jsQR (Apache-2.0): in-app QR decoding on phones without BarcodeDetector (iPhone/Safari). Served locally (strict CSP).
  app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
  app.use(express.static(pub, { extensions: ['html'], maxAge: 0 }));
  app.get('/admin', (req, res) => res.sendFile(path.join(pub, 'admin.html')));
  app.get('/play', (req, res) => res.sendFile(path.join(pub, 'play.html')));

  // ---- errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') err = new HttpError(400, 'Malformed JSON');
    if (err.type === 'entity.too.large') {
      err = new HttpError(413, req.path === '/api/team/round2/file'
        ? `File is larger than the ${settings.get('round2').maxFileMB} MB limit. Zip it, compress textures, or share a link instead.` : 'Request too large');
    }
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? 'Server error — check the server console.' : err.message, details: err.details });
  });
  return app;
}

if (require.main === module) {
  db.open();
  if (seed.isEmpty()) {
    const creds = seed.seed({ demo: process.env.SEED_DEMO !== 'false' });
    console.log('First run: database seeded with mock data.');
    if (creds.length) console.table(creds);
  }
  createApp().listen(config.PORT, config.HOST, () => {
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    console.log(`\n  ★★★★★  WANTED LEVEL VI — control server online\n`);
    console.log(`  Local:    http://localhost:${config.PORT}`);
    ips.forEach((ip) => console.log(`  Network:  http://${ip}:${config.PORT}   ← crews connect here from their phones`));
    console.log(`  Admin:    /admin   (${config.ADMIN_USERNAME} / ${config.ADMIN_PASSWORD === 'wanted6admin' ? 'wanted6admin — CHANGE IT' : '********'})`);
    console.log(`  LLM:      ${settings.get('llm').provider}\n`);
  });
}

module.exports = { createApp };
