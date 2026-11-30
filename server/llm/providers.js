'use strict';
/**
 * LLM provider adapters + presets.
 *
 * Adapters ("API types") take one request shape and return plain text:
 *   chat({ system, messages: [{role:'user'|'assistant', content}], model, temperature, maxTokens,
 *          apiKey, baseUrl, timeoutMs }) -> Promise<string>
 *   models({ apiKey, baseUrl, timeoutMs }) -> Promise<string[]>   (optional; used by the admin "fetch models" button)
 * Errors carry `.status` (HTTP status, 0 for network/timeout) and `.retryAfter` (seconds) so the gateway
 * can fail over and cool a provider down.
 *
 * Presets are one-click setups for well-known services (most with a free tier). They only pre-fill
 * apiType/baseUrl/model; admins can still edit everything. To add a provider, add an adapter or a preset.
 */

class ProviderError extends Error {
  constructor(message, { status = 0, retryAfter = null } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

function retryAfterOf(res, text) {
  const h = Number(res.headers.get('retry-after'));
  if (Number.isFinite(h) && h > 0) return h;
  const m = /retry (?:in|after) ([\d.]+)\s*(ms|s)/i.exec(text || '') || /"retryDelay":\s*"([\d.]+)(s)"/.exec(text || '');
  if (m) return m[2] === 'ms' ? Number(m[1]) / 1000 : Number(m[1]);
  return null;
}

async function request(method, url, headers, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  try {
    const res = await fetch(url, {
      method, signal: ctrl.signal,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    if (!res.ok) {
      const raw = json?.error?.message || json?.error || json?.message || text.slice(0, 300);
      const msg = typeof raw === 'string' ? raw : JSON.stringify(raw);
      throw new ProviderError(`HTTP ${res.status}: ${msg.slice(0, 300)}`, { status: res.status, retryAfter: retryAfterOf(res, text) });
    }
    return json;
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (e.name === 'AbortError') throw new ProviderError(`timed out after ${timeoutMs} ms`);
    throw new ProviderError(`network error: ${e.cause?.code || e.message}`);
  } finally { clearTimeout(timer); }
}

/** Anthropic & Gemini need strictly alternating turns that start with the user. */
function alternate(messages) {
  const out = [];
  for (const m of messages) {
    if (!m.content) continue;
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += `\n${m.content}`;
    else out.push({ role: m.role, content: m.content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out.length ? out : [{ role: 'user', content: '(the crew is waiting)' }];
}

const trimUrl = (u, d) => (u || d).replace(/\/+$/, '');

// Gemini model -> the thinking switch it accepted ({thinkingBudget:0} | {thinkingLevel:'low'} | null). In memory only.
const GEMINI_THINKING = new Map();

const PROVIDERS = {
  mock: {
    label: 'Mock (offline, rule-based)', needsKey: false, defaultModel: 'mock-npc', defaultBaseUrl: '',
    chat: null, // handled by the gateway directly
  },
  openai: {
    label: 'OpenAI-compatible API', needsKey: true, defaultModel: 'gpt-4o-mini', defaultBaseUrl: 'https://api.openai.com/v1',
    async chat({ system, messages, model, temperature, maxTokens, apiKey, baseUrl, timeoutMs }) {
      const m = model || this.defaultModel;
      const body = { model: m, temperature, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...messages] };
      // Reasoning models (gpt-oss, o-series) burn output tokens on hidden thinking; keep it minimal for snappy NPC texts.
      if (/gpt-oss/i.test(m)) body.reasoning_effort = 'low';
      const json = await request('POST', `${trimUrl(baseUrl, this.defaultBaseUrl)}/chat/completions`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, body, timeoutMs);
      const c = json?.choices?.[0]?.message?.content;
      return Array.isArray(c) ? c.map((p) => p.text || '').join('') : (c ?? '');
    },
    async models({ apiKey, baseUrl, timeoutMs }) {
      const json = await request('GET', `${trimUrl(baseUrl, this.defaultBaseUrl)}/models`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, null, timeoutMs);
      return (json?.data || json?.models || []).map((x) => x.id || x.name).filter(Boolean);
    },
  },
  anthropic: {
    label: 'Anthropic API', needsKey: true, defaultModel: 'claude-haiku-5-5', defaultBaseUrl: 'https://api.anthropic.com',
    async chat({ system, messages, model, temperature, maxTokens, apiKey, baseUrl, timeoutMs }) {
      const json = await request('POST', `${trimUrl(baseUrl, this.defaultBaseUrl)}/v1/messages`, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, {
        model: model || this.defaultModel, system, max_tokens: maxTokens, temperature, messages: alternate(messages),
      }, timeoutMs);
      return (json?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    },
    async models({ apiKey, baseUrl, timeoutMs }) {
      const json = await request('GET', `${trimUrl(baseUrl, this.defaultBaseUrl)}/v1/models`, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, null, timeoutMs);
      return (json?.data || []).map((x) => x.id);
    },
  },
  gemini: {
    label: 'Google Gemini API', needsKey: true, defaultModel: 'gemini-3.5-flash', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    async chat({ system, messages, model, temperature, maxTokens, apiKey, baseUrl, timeoutMs }) {
      const m = (model || this.defaultModel).replace(/^models\//, '');
      const url = `${trimUrl(baseUrl, this.defaultBaseUrl)}/models/${encodeURIComponent(m)}:generateContent`;
      const body = (thinking) => ({
        systemInstruction: { parts: [{ text: system }] },
        contents: alternate(messages).map((x) => ({ role: x.role === 'assistant' ? 'model' : 'user', parts: [{ text: x.content }] })),
        generationConfig: { temperature, maxOutputTokens: maxTokens, ...(thinking ? { thinkingConfig: thinking } : {}) },
      });
      // Flash models "think" by default (slow, and it eats the reply budget); NPC texts don't need it. Models differ in
      // which switch they accept (thinkingBudget 0 vs thinkingLevel low), so try them in turn and remember what worked.
      const known = GEMINI_THINKING.get(m);
      const options = known !== undefined ? [known] : [{ thinkingBudget: 0 }, { thinkingLevel: 'low' }, null];
      let json;
      for (let i = 0; i < options.length; i++) {
        try {
          json = await request('POST', url, { 'x-goog-api-key': apiKey }, body(options[i]), timeoutMs);
          GEMINI_THINKING.set(m, options[i]);
          break;
        } catch (err) {
          const thinkingRejected = err.status === 400 && (/thinking|invalid argument/i.test(err.message));
          if (!thinkingRejected || i === options.length - 1) { if (known !== undefined && thinkingRejected) GEMINI_THINKING.delete(m); throw err; }
        }
      }
      const cand = json?.candidates?.[0];
      if (!cand && json?.promptFeedback?.blockReason) throw new ProviderError(`blocked by safety filter (${json.promptFeedback.blockReason})`, { status: 400 });
      return (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    },
    async models({ apiKey, baseUrl, timeoutMs }) {
      const json = await request('GET', `${trimUrl(baseUrl, this.defaultBaseUrl)}/models?pageSize=200`, { 'x-goog-api-key': apiKey }, null, timeoutMs);
      return (json?.models || []).filter((x) => (x.supportedGenerationMethods || []).includes('generateContent')).map((x) => x.name.replace(/^models\//, ''));
    },
  },
};

/**
 * One-click presets. `free` describes the cost model honestly; limits change often, so the admin page links
 * to each provider's own limits page instead of hard-coding numbers.
 */
const PRESETS = [
  { id: 'groq', label: 'Groq', provider: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    free: 'Free tier, no card. Very fast. Daily token cap per model, so add a second model/provider as backup.',
    keyUrl: 'https://console.groq.com/keys', limitsUrl: 'https://console.groq.com/settings/limits' },
  { id: 'gemini', label: 'Google Gemini', provider: 'gemini', baseUrl: '', model: 'gemini-3.5-flash',
    models: ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite'],
    free: 'Free tier with a Google account. Daily request cap per model is small, so best as a backup.',
    keyUrl: 'https://aistudio.google.com/apikey', limitsUrl: 'https://aistudio.google.com/rate-limit' },
  { id: 'openrouter', label: 'OpenRouter (free models)', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free',
    models: ['meta-llama/llama-3.3-70b-instruct:free', 'openai/gpt-oss-20b:free'],
    free: 'Models ending in ":free" cost nothing; low daily cap unless the account has credit. Good extra backup.',
    keyUrl: 'https://openrouter.ai/keys', limitsUrl: 'https://openrouter.ai/docs/api-reference/limits' },
  { id: 'cerebras', label: 'Cerebras', provider: 'openai', baseUrl: 'https://api.cerebras.ai/v1', model: 'gpt-oss-120b',
    models: ['gpt-oss-120b'],
    free: 'Very fast. Now a trial credit rather than a permanent free tier; check your account.',
    keyUrl: 'https://cloud.cerebras.ai', limitsUrl: 'https://inference-docs.cerebras.ai/support/rate-limits' },
  { id: 'ollama', label: 'Ollama (local, no key)', provider: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1:8b',
    models: ['llama3.1:8b', 'qwen2.5:7b', 'gemma2:9b'],
    free: 'Completely free and unlimited: runs on a laptop at the venue (a GPU helps). No internet needed.',
    keyUrl: 'https://ollama.com/download', limitsUrl: '' },
  { id: 'openai', label: 'OpenAI (paid)', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
    models: ['gpt-4o-mini'], free: 'Paid, pay-as-you-go.', keyUrl: 'https://platform.openai.com/api-keys', limitsUrl: '' },
  { id: 'anthropic', label: 'Anthropic Claude (paid)', provider: 'anthropic', baseUrl: '', model: 'claude-haiku-5-5',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-5'], free: 'Paid, pay-as-you-go.', keyUrl: 'https://console.anthropic.com/settings/keys', limitsUrl: '' },
  { id: 'custom', label: 'Custom / other', provider: 'openai', baseUrl: '', model: '', models: [], free: 'Any OpenAI-compatible endpoint (Together, LM Studio, vLLM…).', keyUrl: '', limitsUrl: '' },
];

function list() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, needsKey: p.needsKey, defaultModel: p.defaultModel, defaultBaseUrl: p.defaultBaseUrl }));
}

module.exports = { PROVIDERS, PRESETS, ProviderError, list, alternate };
