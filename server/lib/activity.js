'use strict';
// Activity feed for the control room (stored + pushed live to admins).
const db = require('../db/db');
const events = require('./events');

function log(type, teamId, message) {
  const r = db.run('INSERT INTO activity(type, team_id, message) VALUES(?, ?, ?)', type, teamId ?? null, message);
  events.publish('admin', 'activity', { id: Number(r.lastInsertRowid), type, teamId, message, created_at: db.now() });
}

function recent(limit = 60) {
  return db.all(`SELECT a.*, t.name AS team_name FROM activity a LEFT JOIN teams t ON t.id = a.team_id
                 ORDER BY a.id DESC LIMIT ?`, limit);
}

module.exports = { log, recent };
