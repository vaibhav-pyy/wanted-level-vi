'use strict';
/**
 * Registration CSV import.
 *
 * The registration form (outside this app) exports a CSV with one row per crew:
 *   Pass ID, Team Name, Squad Size, Leader Name, Leader USN, Leader Email, Leader Phone,
 *   Member 2 … Member N  ("Name (USN or phone)"), Registered At
 *
 * Importing is an idempotent sync keyed on the Pass ID:
 *   - a Pass ID we have never seen          → new crew (login code = Pass ID, random PIN shown once)
 *   - a Pass ID we already have              → name / members / registration time updated in place
 *   - an older crew with the same name and no Pass ID → linked to that Pass ID and updated (keeps code + PIN)
 * Crew ids never change, so scores, matches and final-round progress stay attached and every screen
 * (leaderboard, judging, Blackbox, crew phones) picks up the new names/members straight away.
 * Crews that are in the app but missing from the CSV are only reported, never deleted.
 */
const crypto = require('node:crypto');
const db = require('../db/db');
const { HttpError } = require('../lib/http');
const { hashSecret } = require('../lib/auth');

const MAX_ROWS = 2000;
const MAX_MEMBERS = 8;
const COLORS = ['#ff3ea5', '#ffcb3d', '#3de0ff', '#8b5cff', '#ff7a3d', '#3dff9e', '#ff4d6d', '#5c8bff', '#e0ff3d', '#ff9ef0'];

// ---------------------------------------------------------------- CSV parsing (RFC 4180)
function parseCsv(text) {
  let s = String(text || '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1); // Excel BOM
  const firstLine = s.slice(0, s.search(/\r?\n|$/));
  const delim = !firstLine.includes(',') && firstLine.includes(';') ? ';' : ',';
  const rows = []; let row = []; let field = ''; let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

const key = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const normPass = (v) => clean(v).toUpperCase().replace(/\s+/g, '');
const USN_RE = /^\d[A-Z]{2}\d{2}[A-Z]{2,3}\d{3}$/i;

function normPhone(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  return d.slice(0, 20);
}

/** "Asha Rao (1NH25AI001)" / "Asha Rao (9876543210)" / "Asha Rao" → member */
function parseMember(raw) {
  const s = clean(raw);
  if (!s) return null;
  const m = s.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  const name = clean(m ? m[1] : s);
  const extra = m ? clean(m[2]) : '';
  const member = { name: name.slice(0, 60), usn: '', phone: '', email: '' };
  if (!member.name) return null;
  if (extra) {
    const compact = extra.replace(/\s+/g, '');
    if (USN_RE.test(compact)) member.usn = compact.toUpperCase();
    else if (/^\+?[\d\s-]{8,}$/.test(extra)) member.phone = normPhone(extra);
    else member.usn = compact.toUpperCase().slice(0, 20);
  }
  return member;
}

/** Turn CSV text into normalised registration records (one per data row). */
function readRegistrations(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new HttpError(400, 'The CSV has no registrations (expected a header row and at least one crew).');
  if (rows.length - 1 > MAX_ROWS) throw new HttpError(400, `Too many rows (max ${MAX_ROWS}).`);
  const header = rows[0].map(key);
  const col = (...names) => names.map((n) => header.indexOf(n)).find((i) => i >= 0) ?? -1;
  const c = {
    pass: col('passid', 'pass', 'registrationid', 'id'),
    team: col('teamname', 'team', 'crewname', 'crew'),
    size: col('squadsize', 'teamsize', 'size'),
    lname: col('leadername', 'leader', 'captainname'),
    lusn: col('leaderusn', 'usn'),
    lemail: col('leaderemail', 'email'),
    lphone: col('leaderphone', 'phone'),
    at: col('registeredat', 'timestamp', 'registeredon'),
  };
  const missing = [['Pass ID', c.pass], ['Team Name', c.team], ['Leader Name', c.lname]].filter(([, i]) => i < 0).map(([n]) => n);
  if (missing.length) throw new HttpError(400, `This doesn't look like the registration export — missing column(s): ${missing.join(', ')}.`);
  const memberCols = header.map((h, i) => [h, i]).filter(([h]) => /^member\d+$/.test(h))
    .sort((a, b) => Number(a[0].slice(6)) - Number(b[0].slice(6))).map(([, i]) => i);

  return rows.slice(1).map((r, i) => {
    const v = (idx) => (idx >= 0 ? clean(r[idx]) : '');
    const leader = v(c.lname) ? {
      name: v(c.lname).slice(0, 60), usn: v(c.lusn).replace(/\s+/g, '').toUpperCase().slice(0, 20),
      phone: normPhone(v(c.lphone)), email: v(c.lemail).toLowerCase().slice(0, 120),
    } : null;
    const others = memberCols.map((idx) => parseMember(r[idx])).filter(Boolean);
    const at = v(c.at);
    return {
      line: i + 2,
      passId: normPass(v(c.pass)).slice(0, 40),
      name: v(c.team),
      squadSize: c.size >= 0 && v(c.size) !== '' ? Number(v(c.size)) : null,
      members: [leader, ...others].filter(Boolean),
      registeredAt: at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : (at || null),
    };
  });
}

// ---------------------------------------------------------------- planning
const membersKey = (list) => JSON.stringify((list || []).map((m) => [m.name || '', m.usn || '', m.phone || '', m.email || '']));
const parseMembers = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };

function deriveTag(name, passId) {
  const t = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
  return t.length >= 2 ? t : passId.replace(/[^A-Z0-9]/g, '').slice(-4) || 'CRW';
}

/**
 * Work out what an import would do, without writing anything.
 * @returns {{ rows, missing, summary }}
 */
function plan(text) {
  const regs = readRegistrations(text);
  const teams = db.all('SELECT id, name, tag, members, login_code, pass_id, registered_at, status FROM teams');
  const byPass = new Map(teams.filter((t) => t.pass_id).map((t) => [t.pass_id.toUpperCase(), t]));
  const byName = new Map(teams.map((t) => [t.name.toLowerCase(), t]));

  // Duplicate Pass IDs in the file: keep the most recent registration.
  const latest = new Map();
  for (const r of regs) {
    if (!r.passId) continue;
    const prev = latest.get(r.passId);
    if (!prev || String(r.registeredAt || '') >= String(prev.registeredAt || '')) latest.set(r.passId, r);
  }

  const takenNames = new Map(teams.map((t) => [t.name.toLowerCase(), t.id])); // name → team id that owns it
  const takenCodes = new Set(teams.map((t) => t.login_code.toUpperCase()));
  const usnOwners = new Map(); // usn → [passId…] across the file
  const rows = [];

  for (const r of regs) {
    const out = { line: r.line, passId: r.passId, name: r.name, members: r.members, registeredAt: r.registeredAt, warnings: [], changes: [] };
    rows.push(out);
    if (!r.passId) { out.action = 'error'; out.error = 'Missing Pass ID'; continue; }
    if (latest.get(r.passId) !== r) { out.action = 'skip'; out.error = 'Duplicate Pass ID — a newer registration for it is used instead'; continue; }
    if (!r.members.length) { out.action = 'error'; out.error = 'Missing leader name'; continue; }
    if (r.members.length > MAX_MEMBERS) { out.warnings.push(`Only the first ${MAX_MEMBERS} members are kept`); r.members = r.members.slice(0, MAX_MEMBERS); out.members = r.members; }
    if (r.squadSize && r.squadSize !== r.members.length) out.warnings.push(`Squad size says ${r.squadSize} but ${r.members.length} member(s) are listed`);

    // Which existing crew (if any) is this?
    let team = byPass.get(r.passId);
    let link = false;
    if (!team) {
      const same = byName.get(r.name.toLowerCase());
      if (same && !same.pass_id) { team = same; link = true; }
    }

    // Crew name: 2–40 chars, unique across the app.
    let name = r.name.slice(0, 40);
    if (r.name.length > 40) out.warnings.push('Team name cut to 40 characters');
    if (name.length < 2) { out.action = 'error'; out.error = 'Team name must be at least 2 characters'; continue; }
    const owner = takenNames.get(name.toLowerCase());
    if (owner !== undefined && owner !== team?.id) {
      const suffix = ` (${r.passId})`;
      name = `${name.slice(0, 40 - suffix.length)}${suffix}`;
      out.warnings.push(`Another crew is already called "${r.name}", so this one is named "${name}"`);
    }
    if (team) {
      const old = teams.find((t) => t.id === team.id);
      if (old && old.name.toLowerCase() !== name.toLowerCase()) takenNames.delete(old.name.toLowerCase());
    }
    takenNames.set(name.toLowerCase(), team ? team.id : `new:${r.passId}`);
    out.name = name;

    r.members.forEach((m) => { if (m.usn) usnOwners.set(m.usn, [...(usnOwners.get(m.usn) || []), r.passId]); });

    if (!team) {
      out.action = 'create';
      let code = r.passId.slice(0, 20);
      if (takenCodes.has(code.toUpperCase())) {
        let i = 2; while (takenCodes.has(`${code.slice(0, 17)}-${i}`)) i++;
        code = `${code.slice(0, 17)}-${i}`;
        out.warnings.push(`Login code ${r.passId} was taken, using ${code}`);
      }
      takenCodes.add(code.toUpperCase());
      out.loginCode = code;
      out.tag = deriveTag(name, r.passId);
      continue;
    }

    out.teamId = team.id;
    out.loginCode = team.login_code;
    if (link) out.changes.push(`linked to Pass ID ${r.passId}`);
    if (team.name !== name) out.changes.push(`name "${team.name}" → "${name}" (their login username changes too)`);
    const before = parseMembers(team.members);
    if (membersKey(before) !== membersKey(r.members)) out.changes.push(`members ${before.length} → ${r.members.length}${before.length === r.members.length ? ' (details changed)' : ''}`);
    if ((team.registered_at || null) !== (r.registeredAt || null) && r.registeredAt) out.changes.push('registration time');
    if (team.status === 'disqualified') out.warnings.push('Crew is disqualified — details are updated, status is unchanged');
    out.action = out.changes.length ? (link ? 'link' : 'update') : 'unchanged';
  }

  // Same USN registered in more than one crew.
  for (const [usn, passes] of usnOwners) {
    const uniq = [...new Set(passes)];
    if (uniq.length < 2) continue;
    rows.filter((x) => uniq.includes(x.passId) && x.action !== 'skip').forEach((x) => x.warnings.push(`USN ${usn} also appears in ${uniq.filter((p) => p !== x.passId).join(', ')}`));
  }

  const inFile = new Set(regs.map((r) => r.passId));
  const missing = teams.filter((t) => t.pass_id && !inFile.has(t.pass_id.toUpperCase())).map((t) => ({ teamId: t.id, name: t.name, passId: t.pass_id }));
  const count = (a) => rows.filter((x) => x.action === a).length;
  return {
    rows, missing,
    summary: { total: rows.length, create: count('create'), update: count('update') + count('link'), unchanged: count('unchanged'),
      skipped: count('skip'), errors: count('error'), warnings: rows.reduce((n, x) => n + x.warnings.length, 0), missing: missing.length },
  };
}

// ---------------------------------------------------------------- apply
/**
 * Apply the import. Crews sign in with username = team name and password = Pass ID, so the returned
 * `credentials` is a login sheet for every crew in the file (new ones flagged). New crews also get a random
 * PIN hash so the column stays NOT NULL; HQ can issue a fallback PIN from the Crews page if ever needed.
 */
function apply(text) {
  const p = plan(text);
  const credentials = [];
  const colorOffset = db.get('SELECT COUNT(*) AS n FROM teams').n;
  db.tx(() => {
    let k = 0;
    for (const r of p.rows) {
      const members = JSON.stringify(r.members);
      if (r.action === 'create') {
        const pin = String(crypto.randomInt(1000, 10000));
        const info = db.run('INSERT INTO teams(name, tag, color, members, login_code, pin_hash, pass_id, registered_at) VALUES(?,?,?,?,?,?,?,?)',
          r.name, r.tag, COLORS[(colorOffset + k++) % COLORS.length], members, r.loginCode, hashSecret(pin), r.passId, r.registeredAt);
        r.teamId = Number(info.lastInsertRowid);
      } else if (r.action === 'update' || r.action === 'link') {
        db.run('UPDATE teams SET name = ?, members = ?, pass_id = ?, registered_at = COALESCE(?, registered_at) WHERE id = ?',
          r.name, members, r.passId, r.registeredAt, r.teamId);
      }
      if (r.teamId && ['create', 'update', 'link', 'unchanged'].includes(r.action)) {
        credentials.push({ teamId: r.teamId, username: r.name, password: r.passId, isNew: r.action === 'create',
          leader: r.members[0]?.name || '', phone: r.members[0]?.phone || '' });
      }
    }
  });
  return { ...p, credentials };
}

module.exports = { parseCsv, parseMember, readRegistrations, plan, apply };
