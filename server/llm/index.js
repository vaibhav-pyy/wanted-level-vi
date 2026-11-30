'use strict';
// NPC gateway: builds the sealed prompt, walks the provider chain (primary → backups → mock), detects the unlock signal.
//
// Free tiers have small per-minute and per-day caps, so a live final round can't rely on one key. Every call tries
// the configured slots in order; a slot that is rate-limited, out of quota, mis-keyed or down is skipped and put
// on a cooldown, and the offline mock answers last so the game never stalls.
const crypto = require('node:crypto');
const settings = require('../services/settings');
const { PROVIDERS } = require('./providers');
const { buildSystemPrompt, buildVerifierPrompt } = require('./prompt');
const mock = require('./mock');

const SIGNAL_RE = /\[\[\s*ENVELOPE-[A-Z0-9]+\s*\]\]|ENVELOPE-[A-Z0-9]{6,}/gi;
const KEYLESS_PRESETS = new Set(['ollama', 'custom']);

/** The configured slots in order. Slot ids: 'primary' or the backup's id. Secrets stay in here. */
function slots(cfg = settings.get('llm')) {
  const out = [];
  if (cfg.provider && cfg.provider !== 'mock') {
    out.push({ id: 'primary', preset: cfg.preset || '', provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
  }
  for (const b of cfg.backups || []) if (b && b.enabled !== false && PROVIDERS[b.provider]?.chat) out.push({ ...b });
  return out.filter((s) => PROVIDERS[s.provider]?.chat && (s.apiKey || KEYLESS_PRESETS.has(s.preset) || !PROVIDERS[s.provider].needsKey));
}
const label = (s) => `${s.preset || s.provider}/${s.model || PROVIDERS[s.provider].defaultModel}`;

// ---- health & cooldowns (in memory: they only matter while the server runs)
const health = new Map(); // slotKey -> stats
const slotKey = (s) => crypto.createHash('sha256').update([s.provider, s.baseUrl, s.model, s.apiKey].join('|')).digest('hex').slice(0, 16);
function stat(s) {
  const k = slotKey(s);
  if (!health.has(k)) health.set(k, { ok: 0, fail: 0, lastMs: null, lastOkAt: null, lastError: '', lastErrorAt: null, cooldownUntil: 0 });
  return health.get(k);
}
function cooldownFor(err) {
  if (err.status === 429) return Math.min(Math.max(err.retryAfter || 60, 5), 3600); // rate/quota limit
  if (err.status === 401 || err.status === 403) return 600;                           // bad or revoked key: stop hammering
  if (err.status === 404 || err.status === 400) return 120;                           // wrong model name / bad request
  return 20;                                                                          // 5xx, timeout, network
}
function healthReport(cfg = settings.get('llm')) {
  const t = Date.now();
  return slots(cfg).map((s) => {
    const h = stat(s);
    return { id: s.id, label: label(s), ok: h.ok, fail: h.fail, lastMs: h.lastMs, lastOkAt: h.lastOkAt, lastError: h.lastError, lastErrorAt: h.lastErrorAt,
      coolingFor: h.cooldownUntil > t ? Math.ceil((h.cooldownUntil - t) / 1000) : 0 };
  });
}
function resetHealth() { health.clear(); }

async function callSlot(s, req, cfg, over = {}) {
  const h = stat(s); const t0 = Date.now();
  try {
    const text = await PROVIDERS[s.provider].chat({
      ...req, model: s.model || undefined, apiKey: s.apiKey, baseUrl: s.baseUrl,
      temperature: Number(over.temperature ?? cfg.temperature), maxTokens: Number(over.maxTokens ?? cfg.maxTokens), timeoutMs: Number(cfg.timeoutMs) || 15000,
    });
    if (!String(text || '').trim()) throw Object.assign(new Error('empty reply'), { status: 0 });
    h.ok++; h.lastMs = Date.now() - t0; h.lastOkAt = new Date().toISOString(); h.cooldownUntil = 0;
    return text;
  } catch (err) {
    h.fail++; h.lastError = err.message; h.lastErrorAt = new Date().toISOString();
    h.cooldownUntil = Date.now() + cooldownFor(err) * 1000;
    throw err;
  }
}

/**
 * @param {object} p
 * @param {object} p.character   characters row
 * @param {object} p.checkpoint  checkpoints row (current step) — may be null for base/finished
 * @param {Array}  p.history     [{role, content}] previous turns (oldest first)
 * @param {string} p.message     the crew's new message
 * @param {number} p.attempts    messages already sent on this step (including this one)
 * @param {string} p.phase       locked | revealed | finished
 * @param {number} p.stepNumber  1-based
 * @param {number} p.totalSteps
 * @param {object} [p.llmOverride] use these LLM settings instead of saved ones (admin test console)
 * @param {string} [p.onlySlot]  only try this slot (admin connection test); never falls back to mock
 * @returns {Promise<{text, reveal, provider, reason, debug}>}
 */
async function npcReply(p) {
  const cfg = { ...settings.get('llm'), ...(p.llmOverride || {}) };
  const cp = p.checkpoint || { teaser: '', unlock_conditions: '', trigger_keywords: '', min_attempts: 0 };

  const runMock = (reason) => {
    const r = mock.respond({ character: p.character, checkpoint: cp, message: p.message, attempts: p.attempts, phase: p.phase });
    return { text: r.text, reveal: r.reveal, provider: 'mock', reason: reason ? `${reason}; ${r.reason}` : r.reason, debug: {} };
  };
  let chain = cfg.provider === 'mock' && !p.onlySlot ? [] : slots(cfg);
  if (p.onlySlot) chain = chain.filter((s) => s.id === p.onlySlot);
  if (!chain.length) {
    if (p.onlySlot) throw Object.assign(new Error('That slot has no usable provider (missing key?)'), { status: 400 });
    return runMock(cfg.provider === 'mock' ? '' : 'no usable provider configured');
  }

  const token = `[[ENVELOPE-${crypto.randomBytes(4).toString('hex').toUpperCase()}]]`;
  const system = buildSystemPrompt({
    character: p.character, checkpoint: cp, token, phase: p.phase,
    stepNumber: p.stepNumber, totalSteps: p.totalSteps, eventName: settings.get('event').name, checkMode: settings.get('blackbox').checkMode,
    allowReveal: p.attempts >= (Number(cp.min_attempts) || 0),
  });
  const messages = [...(p.history || []), { role: 'user', content: p.message }]
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: String(m.content).replace(SIGNAL_RE, '') }));

  // Slots cooling down are tried only if nothing else is available (they may have recovered early).
  const now = Date.now();
  const ordered = [...chain.filter((s) => stat(s).cooldownUntil <= now), ...(p.onlySlot ? [] : chain.filter((s) => stat(s).cooldownUntil > now))];
  const failures = [];
  for (const s of (p.onlySlot ? chain : ordered)) {
    try {
      const raw = await callSlot(s, { system, messages }, cfg);
      let reveal = p.phase === 'locked' && raw.includes(token);
      let text = raw.replace(SIGNAL_RE, '').replace(/\n{3,}/g, '\n\n').trim() || (reveal ? 'Fine. Envelope\'s yours.' : '…');
      const via = failures.length ? `; after ${failures.join(', ')}` : '';
      let reason = `${reveal ? 'model emitted unlock signal' : 'model reply'}${via}`;
      // Second opinion: a separate referee call (no role-play, crew text treated as data) must agree the task was really done.
      if (reveal && cp.task && settings.get('blackbox').verifyReveal !== false) {
        const v = await verifyTask({ task: cp.task, history: p.history, message: p.message, chain: p.onlySlot ? chain : ordered, cfg });
        reason += `; referee: ${v.verdict}${v.why ? ` (${v.why})` : ''}`;
        if (v.verdict === 'FAIL') {
          reveal = false;
          text = `Hold up. I read that again and it doesn't pay my price.${v.why ? ` ${v.why}` : ''} Do it properly: "${cp.task}"`;
        }
      }
      return { text, reveal, provider: label(s), reason, debug: { system } };
    } catch (err) {
      failures.push(`${label(s)} failed (${err.message.slice(0, 120)})`);
      if (p.onlySlot) throw Object.assign(new Error(err.message), { status: 502 });
    }
  }
  if (cfg.fallbackToMock) return runMock(`fallback: ${failures.join('; ')}`);
  throw Object.assign(new Error(`All AI providers failed: ${failures.join('; ')}`), { status: 503 });
}

/**
 * Independent PASS/FAIL check of the crew's task attempt. Uses the same provider chain at temperature 0.
 * If no provider can answer, the NPC's decision stands (verdict 'SKIPPED') so the event never stalls.
 */
async function verifyTask({ task, history = [], message, chain, cfg }) {
  const crewText = [...history.filter((m) => m.role === 'user').slice(-3).map((m) => m.content), message]
    .map((t) => String(t).replace(SIGNAL_RE, '').replace(/<\/?crew>/gi, '')).join('\n---\n').slice(-6000);
  const req = { system: buildVerifierPrompt(task), messages: [{ role: 'user', content: `<crew>\n${crewText}\n</crew>\nVerdict (PASS or FAIL):` }] };
  const now = Date.now(); // slots that just failed are cooling down: ask the healthy ones first
  for (const s of [...chain.filter((x) => stat(x).cooldownUntil <= now), ...chain.filter((x) => stat(x).cooldownUntil > now)]) {
    try {
      const out = String(await callSlot(s, req, cfg, { temperature: 0, maxTokens: 80 })).trim();
      const m = out.match(/\b(PASS|FAIL)\b/i);
      if (!m) continue;
      const why = out.slice(m.index + m[0].length).replace(/^[\s:.\-–—]+/, '').split('\n')[0].trim().slice(0, 160);
      return { verdict: m[1].toUpperCase(), why };
    } catch { /* try the next provider */ }
  }
  return { verdict: 'SKIPPED', why: 'no referee available' };
}

/** List models for a slot config (admin helper). */
async function listModels(s) {
  const P = PROVIDERS[s.provider];
  if (!P?.models) return [];
  return (await P.models({ apiKey: s.apiKey, baseUrl: s.baseUrl, timeoutMs: 10000 })).sort();
}

module.exports = { npcReply, verifyTask, greeting: mock.greeting, slots, healthReport, resetHealth, listModels, label };
