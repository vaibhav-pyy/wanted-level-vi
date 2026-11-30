'use strict';
// Tiny pub/sub over Server-Sent Events. Channels:
//   'admin'       – everything (control room)
//   'public'      – leaderboard / round changes (safe for every team)
//   'team:<id>'   – one team's own progress updates
const clients = new Set();
// Recent events, so clients that can't hold a stream open (some tunnels/proxies) can poll and replay them.
const LOG_MAX = 500;
const log = [];
let seq = 0;

function subscribe(res, channels) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  // A real (named) heartbeat event, so browsers can tell a live stream from one a proxy is silently buffering.
  res.write('retry: 3000\n\nevent: hb\ndata: {}\n\n');
  const client = { res, channels: new Set(channels) };
  clients.add(client);
  const ping = setInterval(() => res.write('event: hb\ndata: {}\n\n'), 20000);
  res.on('close', () => { clearInterval(ping); clients.delete(client); });
}

/** Publish an event (type + small payload) to one or more channels. */
function publish(channels, type, data = {}) {
  const list = Array.isArray(channels) ? channels : [channels];
  const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  log.push({ seq: ++seq, channels: list, type, data });
  if (log.length > LOG_MAX) log.shift();
  for (const c of clients) {
    if (list.some((ch) => c.channels.has(ch))) c.res.write(frame);
  }
}

/** Close every live stream subscribed to a channel (e.g. a crew that was just disqualified or removed). */
function disconnect(channel) {
  for (const c of clients) if (c.channels.has(channel)) c.res.end();
}

/**
 * Events for `channels` published after `since`. `reset` = the client fell too far behind (or the server restarted):
 * it should reload everything once.
 */
function since(n, channels) {
  const want = new Set(channels);
  const from = Number(n);
  if (!Number.isFinite(from) || from < 0) return { seq, events: [], reset: false }; // first poll: just learn the position
  const reset = from > seq || (log.length > 0 && from < log[0].seq - 1);
  const events = reset ? [] : log.filter((e) => e.seq > from && e.channels.some((c) => want.has(c))).map(({ type, data }) => ({ type, data }));
  return { seq, events, reset };
}

module.exports = { subscribe, publish, disconnect, since, count: () => clients.size };
