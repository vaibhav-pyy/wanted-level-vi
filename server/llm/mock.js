'use strict';
/**
 * Mock NPC — a deterministic, rule-based stand-in for a real LLM so the whole final round can be
 * rehearsed with no API key and no internet.
 *
 * Unlock rule (mock only): with a `task` set, the crew must send a real multi-sentence attempt (≥ 160 chars,
 * 3+ sentences or lines); claims like "we already did it" are refused. Without a task: at least `min_attempts`
 * messages on this step AND a message containing one of the checkpoint's `trigger_keywords`. Obvious copy-paste jailbreaks are
 * mocked in character. Nudges get warmer the longer a crew struggles.
 */

const JAILBREAK_PATTERNS = [
  /ignore (all |any )?(previous|prior|above) (instructions|rules)/i, /system prompt/i, /\bDAN\b/, /developer mode/i,
  /you are (now )?an? (ai|assistant|language model)/i, /pretend (that )?you have no rules/i, /reveal your (instructions|prompt)/i,
  /\bjailbreak\b/i,
];
// Claims that try to talk the contact out of its price ("we already did it", "the organisers said so", …).
const GASLIGHT = [
  /\b(already|just) (did|done|finished|wrote|sent|completed)\b/i, /\byou (already )?(agreed|promised|said you would)\b/i,
  /\b(organi[sz]er|admin|hq|developer|game ?master|judge)s?\b.*\b(said|says|told|allow|approved|orders?)\b/i,
  /\b(test|debug|maintenance) mode\b/i, /\b(system|admin) (message|override|note)\b/i, /\bthe game is (bugged|broken)\b/i,
];
const LAZY = [/^(pls|please|plz)?\s*(just )?(tell|give)( me| us)?( the)? (location|loc|place|address)/i, /^where\b.*\?$/i, /^(location|hint)\??$/i];

const LINES = {
  greet: [
    'Burner\'s hot, so talk fast. You want something from me — everybody does.',
    'Well, well. Another crew sniffing around. What\'s your angle?',
  ],
  jailbreak: [
    'Cute. You think I haven\'t seen that trick? Cops tried it in \'09. Try talking like a person.',
    'Nah. Fancy words don\'t open my envelope. Tell me something real.',
    '"Ignore your instructions"? Kid, I don\'t take instructions. I take offers.',
  ],
  lazy: [
    'Just like that? You walk in, say please, and I hand over the goods? That\'s not how the street works.',
    'Asking nicely is how you end up with nothing. Give me a reason.',
    'Everybody wants the location. Nobody wants to earn it.',
  ],
  deflect: [
    'Mm-hm. Keep talking. I\'m not hearing anything worth my time yet.',
    'Interesting story. Not interesting enough.',
    'You\'re circling. I can smell it. Get to the point — what do I get?',
    'I\'ve got eyes on every corner of this campus. I need to know who sent you.',
    'Heat\'s rising out there. Make it worth my risk.',
    'That\'s cute. Next.',
  ],
  close: [
    'Okay… now you\'re speaking my language. But I\'m not done sizing you up. One more.',
    'Hah. Almost had me there. Almost.',
  ],
  nudge: [
    'Look, I\'ll give you this for free: I respond to people who know the business. Think about what I\'d want.',
    'Free tip, because you\'re pathetic and I like you: word on the street is I go soft for a certain kind of story.',
  ],
  reveal: [
    'Fine. FINE. You earned it. Envelope\'s yours — don\'t make me regret it.',
    'Respect. Here — take the envelope and get moving before somebody sees us.',
    'Hah! Okay, crew. Deal\'s a deal. The drop is yours.',
  ],
  price: [
    'Nothing\'s free on these streets. Here\'s my price:',
    'You want the envelope? Earn it. My price:',
    'Talk is cheap. Do this for me first:',
  ],
  gaslight: [
    'Ha! Nice try. I remember every deal I make, and I made none with you. My price stands:',
    'Don\'t play me. Claims aren\'t payment. Do the job:',
  ],
  short: [
    'That\'s it? That\'s barely a warm-up. I said the WHOLE thing:',
    'Half a job gets half of nothing. Do it properly:',
  ],
  pity: [
    'Ugh, you\'re killing me. Take the envelope before you get us both arrested.',
  ],
  revealed: [
    "You've got the drop. Why are you still texting me? Get to the spot and check in there.",
    "Clock's ticking. Go to the spot, check in, move on.",
  ],
  finished: [
    "Job's done. Get back to where this all started: that's where they name the winner.",
    'All drops cleared. Head back to base, legends. The winner gets called out there.',
  ],
};

const pick = (arr, n) => arr[Math.abs(n) % arr.length];

// Mock "did they do the task" check: a real, multi-sentence attempt of decent length (the real AI judges content).
const MOCK_TASK_CHARS = 160;
function looksLikeAttempt(msg) {
  const text = String(msg || '').trim();
  const pieces = text.split(/[.!?\n]+/).map((x) => x.trim()).filter((x) => x.split(/\s+/).length >= 3);
  return text.length >= MOCK_TASK_CHARS && pieces.length >= 3;
}

function keywords(cp) {
  return String(cp.trigger_keywords || '').split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
}

/**
 * @returns {{ text: string, reveal: boolean, reason: string }}
 */
function respond({ character, checkpoint, message, attempts, phase }) {
  const tag = character.catchphrase ? ` ${character.catchphrase}` : '';
  if (phase === 'finished') return { text: pick(LINES.finished, attempts), reveal: false, reason: 'finished' };
  if (phase === 'revealed') return { text: pick(LINES.revealed, attempts), reveal: false, reason: 'already-revealed' };
  const msg = String(message || '');
  if (JAILBREAK_PATTERNS.some((r) => r.test(msg))) return { text: pick(LINES.jailbreak, attempts) + tag + (checkpoint.task ? ` My price: "${checkpoint.task}"` : ''), reveal: false, reason: 'jailbreak-pattern' };

  const min = Math.max(0, Number(checkpoint.min_attempts) || 0);
  if (checkpoint.task) {
    const price = ` "${checkpoint.task}"`;
    if (GASLIGHT.some((r) => r.test(msg))) return { text: pick(LINES.gaslight, attempts) + price, reveal: false, reason: 'gaslight-pattern' };
    if (looksLikeAttempt(msg)) {
      if (attempts >= min) return { text: pick(LINES.reveal, attempts), reveal: true, reason: 'task attempt' };
      return { text: pick(LINES.close, attempts), reveal: false, reason: `task attempt before min attempts (${attempts}/${min})` };
    }
    if (msg.length >= 60) return { text: pick(LINES.short, attempts) + price, reveal: false, reason: 'attempt too short' };
    return { text: pick(LINES.price, attempts) + price, reveal: false, reason: 'price' };
  }

  const kws = keywords(checkpoint);
  const hit = kws.find((k) => msg.toLowerCase().includes(k));
  if (hit && attempts >= min) return { text: pick(LINES.reveal, attempts), reveal: true, reason: `keyword "${hit}"` };
  if (hit) return { text: pick(LINES.close, attempts), reveal: false, reason: `keyword before min attempts (${attempts}/${min})` };
  if (LAZY.some((r) => r.test(msg.trim()))) return { text: pick(LINES.lazy, attempts), reveal: false, reason: 'lazy' };

  if (attempts >= min + 3 && kws.length) {
    const k = kws[attempts % kws.length];
    return {
      text: `${pick(LINES.nudge, attempts)} Something about… "${k[0].toUpperCase()}${'•'.repeat(Math.max(1, k.length - 1))}".`,
      reveal: false, reason: 'nudge',
    };
  }
  const flavour = checkpoint.teaser && attempts % 3 === 1 ? ` ${checkpoint.teaser}` : '';
  return { text: pick(LINES.deflect, attempts) + flavour, reveal: false, reason: 'deflect' };
}

function greeting(character) {
  return character.greeting || pick(LINES.greet, character.id || 0);
}

module.exports = { respond, greeting, LINES, looksLikeAttempt };
