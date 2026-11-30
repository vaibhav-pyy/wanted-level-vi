'use strict';
process.removeAllListeners('warning'); // hide node:sqlite's ExperimentalWarning in the launcher
/**
 * Event-day launcher:  npm run event
 *
 * 1. Starts the WANTED LEVEL VI server on this laptop.
 * 2. Opens a free Cloudflare quick tunnel (cloudflared) so phones on ANY network (campus Wi-Fi or mobile data) reach it
 *    over https://….trycloudflare.com. HTTPS also lets the in-app QR scanner use the camera.
 * 3. Saves that address as the link printed into the QR codes, and prints the links for crews and HQ.
 *
 * Quick tunnels: no account needed, but the address changes every time the tunnel restarts and live streaming is not
 * supported (the app falls back to polling by itself). Keep this window open and the laptop awake and online all day.
 * If the address changes, crews keep scanning with the in-app 📷 button (it only reads the code inside the QR).
 */
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
process.chdir(ROOT);
const config = require('../server/config');
const PORT = config.PORT;
const LOCAL = `http://localhost:${PORT}`;

const c = { red: (s) => `\x1b[31m${s}\x1b[0m`, yel: (s) => `\x1b[33m${s}\x1b[0m`, grn: (s) => `\x1b[32m${s}\x1b[0m`, pink: (s) => `\x1b[95m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };
const log = (...a) => console.log(c.pink('[event]'), ...a);

function findCloudflared() {
  const cands = [process.env.CLOUDFLARED, 'cloudflared',
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
    path.join(ROOT, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')].filter(Boolean);
  for (const p of cands) {
    try { if (spawnSync(p, ['--version'], { stdio: 'ignore', timeout: 8000 }).status === 0) return p; } catch { /* next */ }
  }
  return null;
}

/** Loud warnings for things that must not be left at their defaults on a public link. */
function securityCheck() {
  try {
    const db = require('../server/db/db'); db.open();
    const { verifySecret } = require('../server/lib/auth');
    const warn = [];
    for (const [u, pw] of [...new Map([[config.ADMIN_USERNAME, 'wanted6admin'], ['admin', 'wanted6admin'], ['judge', 'judge123']])]) {
      const row = db.get('SELECT password_hash FROM users WHERE username = ?', u);
      if (row && verifySecret(pw, row.password_hash)) warn.push(`HQ account "${u}" still uses its default password (${pw}). Change it in HQ → Settings → HQ accounts.`);
    }
    if (warn.length) { console.log(''); warn.forEach((w) => console.log(c.red(`  ⚠  ${w}`))); console.log(c.red('     Anyone with the public link could sign in to HQ until you do.\n')); }
  } catch (e) { log(c.yel(`(security check skipped: ${e.message})`)); }
}

function saveUrl(url) {
  try {
    const settings = require('../server/services/settings');
    const prev = settings.get('event').publicUrl || '';
    settings.update('event', { publicUrl: url });
    fs.writeFileSync(path.join(config.DATA_DIR, 'public-url.txt'), `${url}\n`);
    return prev;
  } catch (e) { log(c.yel(`could not save the public URL: ${e.message}`)); return ''; }
}

function banner(url, prev) {
  const line = '─'.repeat(66);
  console.log(`\n${c.pink(line)}`);
  console.log(c.b('  ★★★★★  WANTED LEVEL VI is ONLINE'));
  console.log(`\n  Crews (phones, any network):  ${c.grn(c.b(url))}`);
  console.log(`  HQ control room:              ${c.grn(c.b(`${url}/admin`))}`);
  console.log(`  On this laptop:               ${LOCAL}`);
  if (prev && prev !== url) {
    console.log(c.yel(`\n  The public address CHANGED (was ${prev}).`));
    console.log(c.yel('  QR codes printed earlier still work with the in-app 📷 scanner and typed codes,'));
    console.log(c.yel('  but not with the phone camera app. Reprint them from HQ → Final setup → QR codes if you can.'));
  } else if (!prev) {
    console.log(c.yel('\n  Print the QR codes now: HQ → Final setup → QR codes (the address is already filled in).'));
  }
  console.log('\n  Keep this window open and the laptop plugged in, awake and online. Ctrl+C stops everything.');
  console.log(`${c.pink(line)}\n`);
}

async function waitForServer(ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(`${LOCAL}/api/public/event`); if (r.ok) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

let server; let tunnel; let stopping = false;
function stop() {
  stopping = true;
  tunnel?.kill(); server?.kill();
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGINT', stop); process.on('SIGTERM', stop);

function startTunnel(bin) {
  log('opening the Cloudflare tunnel…');
  tunnel = spawn(bin, ['tunnel', '--no-autoupdate', '--url', LOCAL], { stdio: ['ignore', 'pipe', 'pipe'] });
  let found = false;
  const onData = (buf) => {
    const m = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && !found) { found = true; const prev = saveUrl(m[0]); banner(m[0], prev); }
    if (/failed to request quick Tunnel|ERR /.test(String(buf))) log(c.yel(String(buf).trim()));
  };
  tunnel.stdout.on('data', onData); tunnel.stderr.on('data', onData);
  tunnel.on('exit', (code) => {
    if (stopping) return;
    log(c.red(`tunnel stopped (code ${code}). Reconnecting in 5 s… the public address will change.`));
    setTimeout(() => startTunnel(bin), 5000);
  });
}

(async () => {
  log(`starting the server on port ${PORT}…`);
  server = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'server/index.js'], { stdio: 'inherit', env: process.env });
  server.on('exit', (code) => { if (!stopping) { log(c.red(`server stopped (code ${code}).`)); stop(); } });
  if (!await waitForServer()) { log(c.red('the server did not start. See the messages above.')); stop(); return; }
  securityCheck();
  const bin = findCloudflared();
  if (!bin) {
    log(c.red('cloudflared is not installed, so there is no public link yet.'));
    log('Install it once (Windows):  winget install --id Cloudflare.cloudflared   then run  npm run event  again.');
    log(`The site still works on this laptop (${LOCAL}) and on the same Wi-Fi via the Network address above.`);
    return;
  }
  startTunnel(bin);
})();
